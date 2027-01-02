#!/usr/bin/env python3
"""Runs every check a release needs, at the same time instead of one by one.

  python3 scripts/check.py               everything
  python3 scripts/check.py --workers 4   how many of the API's database tests run at once (default 3)
  python3 scripts/check.py --only sql    some of: typecheck, api, web, sql, db (comma separated)

typecheck  cd api && npm run typecheck
api        cd api && npm test, without the files that db runs whole
web        cd web && npm run build
sql        db/test-local.sh
db         the API's database tests (PCRM_TEST_DB=1 PCRM_TEST_OAUTH=1). Two test
           files must never use one database, at once or after each other (some
           leave queued work behind), so each file gets a fresh copy of a
           migrated one.

The databases are in new clusters in a temporary folder, removed at the end:
never a real one, and never the local playground in /tmp/pcrm-test-db. Needs
npm ci done in api/ and web/, and Postgres (18, as the CRM runs) on the PATH.
Ends with 1 if anything failed, and keeps the logs then.
"""
import argparse
import os
import queue
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALL = ['typecheck', 'api', 'web', 'sql', 'db']
# the longest files first, so none of them is left running alone at the end
SLOW_FIRST = [
  'src/automations/outbox-db.test.ts', 'src/automations/lost-database-db.test.ts', 'src/email/campaigns-db.test.ts', 'src/mailbox/sync-db.test.ts',
  'src/import-groups.test.ts', 'src/search-db.test.ts', 'src/lookups-db.test.ts', 'src/view-queue.test.ts'
]
# Postgres refuses to run as root (cloud sessions): its own user runs it there
AS_PG = ['runuser', '-u', 'postgres', '--', 'env', 'PATH=' + os.environ['PATH']] if os.geteuid() == 0 else []

results = []
results_lock = threading.Lock()


def run(name, cmd, log, cwd=ROOT, env=None):
  """Runs one command into its log file and reports how it ended."""
  start = time.time()
  with open(log, 'w') as out:
    code = subprocess.run(cmd, cwd=cwd, env={**os.environ, **(env or {})}, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT).returncode
  took = time.time() - start
  with results_lock:
    results.append((name, code, took, log))
    print(f"{'ok    ' if code == 0 else 'FAILED'} {took:5.0f}s  {name}", flush=True)
  return code


def free_port():
  with socket.socket() as s:
    s.bind(('127.0.0.1', 0))
    return s.getsockname()[1]


def quiet(cmd, **kw):
  p = subprocess.run(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, **kw)
  if p.returncode:
    raise RuntimeError(f"{' '.join(map(str, cmd[:6]))} failed:\n{p.stdout[-3000:]}")
  return p.stdout


class Cluster:
  """A throwaway Postgres in the work folder."""

  def __init__(self, work, name):
    self.data = work / name
    self.port = free_port()
    # test results depend on English sorting; ICU has it where the system does not
    locales = subprocess.run(['locale', '-a'], stdout=subprocess.PIPE, text=True).stdout.lower()
    english = ['--locale=en_US.UTF-8'] if re.search(r'^en_us\.utf-?8$', locales, re.M) else ['--locale-provider=icu', '--icu-locale=en-US', '--locale=C.UTF-8']
    quiet(AS_PG + ['initdb', '-D', str(self.data), '-U', 'postgres', '--auth=trust', '-E', 'UTF8', *english])
    quiet(AS_PG + ['pg_ctl', '-D', str(self.data), '-w', '-l', str(self.data / 'log'),
      '-o', f"-p {self.port} -k '{self.data}' -c listen_addresses=127.0.0.1 -c fsync=off", 'start'])

  def sql(self, *args, db='postgres', env=None):
    quiet(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', str(self.port), '-U', 'postgres', '-d', db, *args], env={**os.environ, **(env or {})})

  def stop(self):
    subprocess.run(AS_PG + ['pg_ctl', '-D', str(self.data), '-m', 'immediate', 'stop'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def sql_suite(cluster, logs):
  run('sql', AS_PG + ['env', f'PCRM_TEST_PGDATA={cluster.data}', f'PCRM_TEST_PORT={cluster.port}', 'bash', str(ROOT / 'db/test-local.sh')], logs / 'sql.log')


def db_test_files():
  return [str(p.relative_to(ROOT / 'api')) for p in sorted((ROOT / 'api/src').rglob('*.test.ts')) if re.search(r'PCRM_TEST_(DB|OAUTH)\b', p.read_text())]


def db_tests(cluster, logs, workers):
  main = 'profitpad_crm_db'
  cluster.sql('-c', f'create database {main}')
  cluster.sql('-f', str(ROOT / 'db/bootstrap/000_superuser.sql'), db=main)
  env = {'PGHOST': '127.0.0.1', 'PGPORT': str(cluster.port), 'PGOPTIONS': '-c pcrm.skip_example_records=on'}
  if run('db: migrations', ['bash', str(ROOT / 'db/migrate.sh')], logs / 'migrate.log', env=env):
    return
  cluster.sql('-f', str(ROOT / 'db/bootstrap/001_api_login.sql'), db=main, env={'PCRM_API_PASSWORD': 'test'})
  # some tests look past the access rules to check what was stored
  cluster.sql('-c', 'alter role pc_api_login superuser')

  files = db_test_files()
  files.sort(key=lambda f: SLOW_FIRST.index(f) if f in SLOW_FIRST else len(SLOW_FIRST))
  todo = queue.Queue()
  for f in files:
    todo.put(f)

  def worker():
    env = {
      'PCRM_TEST_DB': '1', 'PCRM_TEST_OAUTH': '1', 'PGHOST': '127.0.0.1', 'PGPORT': str(cluster.port), 'PGUSER': 'pc_api_login',
      'PGPASSWORD': 'test', 'UI_URL': 'http://localhost:5173', 'PUBLIC_API_URL': 'http://localhost:3000'
    }
    while True:
      try:
        f = todo.get_nowait()
      except queue.Empty:
        return
      n = files.index(f)
      cluster.sql('-c', f'create database check_{n} template {main}')
      env['PGDATABASE'] = f'check_{n}'
      run(f'db: {f}', ['npx', 'tsx', '--test', f], logs / (f.replace('/', '_') + '.log'), cwd=ROOT / 'api', env=env)

  together([(worker, ())] * workers)


def together(jobs):
  """Runs the jobs at once and waits. A job that breaks counts as a failure."""
  def guarded(fn, args):
    try:
      fn(*args)
    except Exception as e:
      with results_lock:
        results.append((fn.__name__, 1, 0, None))
        print(f'FAILED  {fn.__name__}: {e}', flush=True)
  threads = [threading.Thread(target=guarded, args=j) for j in jobs]
  for t in threads:
    t.start()
  for t in threads:
    t.join()


def main():
  ap = argparse.ArgumentParser(description='Runs every check a release needs, at the same time.')
  ap.add_argument('--workers', type=int, default=3)
  ap.add_argument('--only', default=','.join(ALL))
  a = ap.parse_args()
  only = a.only.split(',')
  if a.workers < 1 or not set(only) <= set(ALL):
    ap.error(f"--workers is at least 1, and --only takes: {', '.join(ALL)}")
  need = [d for d in ('api', 'web') if not (ROOT / d / 'node_modules').is_dir()]
  if need:
    sys.exit(f"run npm ci first in: {', '.join(need)}")
  if {'sql', 'db'} & set(only) and not (shutil.which('initdb') and shutil.which('pg_ctl')):
    sys.exit('initdb and pg_ctl are not on the PATH (Homebrew: $(brew --prefix postgresql@18)/bin)')

  if 'sql' in only:
    version = re.search(r'(\d+)', quiet(['initdb', '--version']))
    if version and version.group(1) != '18':
      print(f'note: this is Postgres {version.group(1)}; the CRM runs 18 (Homebrew: brew install postgresql@18), so a test can go differently there')
  # stopped halfway (Ctrl+C, a timeout): still stop the clusters
  signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))

  api_tests = ['npm', 'test']
  if 'db' in only:
    there = set(db_test_files())
    api_tests = ['npx', 'tsx', '--test', *sorted(f for f in (str(p.relative_to(ROOT / 'api')) for p in (ROOT / 'api/src').rglob('*.test.ts')) if f not in there)]

  start = time.time()
  # short path: Postgres puts a socket in it, and those have a length limit
  work = Path(tempfile.mkdtemp(prefix='pcrm-check.', dir='/tmp'))
  logs = Path(tempfile.mkdtemp(prefix='pcrm-check-logs.', dir='/tmp'))
  if AS_PG:
    shutil.chown(work, 'postgres')
  clusters = []
  try:
    jobs = []
    if 'sql' in only:
      clusters.append(Cluster(work, 'sql'))
      jobs.append((sql_suite, (clusters[-1], logs)))
    if 'db' in only:
      clusters.append(Cluster(work, 'db'))
      jobs.append((db_tests, (clusters[-1], logs, a.workers)))
    for name, cmd, cwd in [('typecheck', ['npm', 'run', 'typecheck'], 'api'), ('api', api_tests, 'api'), ('web', ['npm', 'run', 'build'], 'web')]:
      if name in only:
        jobs.append((run, (name, cmd, logs / f'{name}.log', ROOT / cwd)))
    together(jobs)
  finally:
    for c in clusters:
      c.stop()
    shutil.rmtree(work, ignore_errors=True)

  failed = [r for r in results if r[1]]
  print(f'\n{len(results) - len(failed)} passed, {len(failed)} failed in {time.time() - start:.0f}s')
  for name, _, _, log in failed:
    print(f'  {name}' + (f': {log}' if log else ''))
  if failed:
    sys.exit(1)
  shutil.rmtree(logs, ignore_errors=True)


if __name__ == '__main__':
  main()
