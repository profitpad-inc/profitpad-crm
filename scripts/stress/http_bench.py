#!/usr/bin/python3
"""HTTP load test against the CRM API, using the same requests the web app sends.

  /usr/bin/python3 http_bench.py single            # each scenario alone, 5 runs, latency
  /usr/bin/python3 http_bench.py concurrent 10 60  # 10 simulated users for 60 s
  /usr/bin/python3 http_bench.py ramp 25,50,100,150 150  # realistic users (about 15 s between actions), 150 s a step,
                                                         # stops once p95 passes 2 s or more than 1% fail

PCRM_MIX=full adds the rest of the CRM to concurrent and ramp: opening the app, the home page, tasks, lists, deal pages, timelines,
texts, activity tables, logging calls, the CRM's own report pages, the custom views of views.py, and landing page visits beside the users
(needs load_emails, load_sms, load_calls, load_tasks, load_page, load_traffic and views.py). The default mix is the November 2026 one, for comparing.
PCRM_MIX=sales is the same pages weighted like a sales rep's day: half the actions open a dashboard, about a tenth a plain table.
PCRM_CALLS=ssh_alias transcribes recorded calls on that server during the test (calls_load.mjs; make the call with make_call.py and give it
in PCRM_CALL_AUDIO). PCRM_CALLS_PER_50=60 is how many an hour for every 50 users: 20 sales reps at 2.5 and 10 customer service reps at 1.
PCRM_SKIP=name,name leaves scenarios out of the mix, such as pages that cannot load at all (say so in the results).
PCRM_OLD_COUNT=1 asks for rows and total in one request, for servers up to v0.4.1. Without it a table's time is until its rows show; the total is still counted.
PCRM_PAGE_VISITS=9 sets the page visits a minute sent beside the users (web/Caddyfile allows one address 30 public requests a minute, and a visit makes 3).

Needs PCRM_API_KEY (or a key file path in PCRM_API_KEY_FILE) and PCRM_API_URL (default https://crm.profitpad.com).
"""
import json, os, random, shlex, statistics, subprocess, sys, threading, time, urllib.request, urllib.error, uuid

from views import VIEWS, params_of

BASE = os.environ.get('PCRM_API_URL', 'https://crm.profitpad.com')
KEY = os.environ.get('PCRM_API_KEY') or open(os.environ['PCRM_API_KEY_FILE']).read().strip()
TIMEOUT = 60
OWNERS = [f'000000000{i}' for i in range(3, 9)]  # the placeholder salespeople (load_owners.sql)
SALES = os.environ.get('PCRM_MIX') == 'sales'
FULL = SALES or os.environ.get('PCRM_MIX') == 'full'
NAME = ['name']
OLD_COUNT = os.environ.get('PCRM_OLD_COUNT') == '1'  # rows and total in one request, as the web app did up to v0.4.1
PAGE = 'stress-test-page'


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header('Authorization', 'Bearer ' + KEY)
    if data is not None:
        req.add_header('Content-Type', 'application/json')
    t = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            payload = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        payload, status = e.read(), e.code
    except Exception as e:  # timeouts, resets
        return 0, (time.perf_counter() - t) * 1000, str(e).encode()
    return status, (time.perf_counter() - t) * 1000, payload


def rows_then_total(rows, total):
    # the web app shows the rows as soon as they arrive and the total when it is
    # counted, so the time is the rows' own; the action ends, and fails, with both
    got = []
    th = threading.Thread(target=lambda: got.append(call(*total)))
    th.start()
    s, ms, p = call(*rows)
    th.join()
    return (s, ms, p) if s != 200 or got[0][0] == 200 else (got[0][0], ms, got[0][2])


def search(obj, **body):
    path = f'/v1/objects/{obj}/search'
    if ('query' in body or 'filter_groups' in body) and not OLD_COUNT:
        what = {k: body[k] for k in ('query', 'filter_groups') if k in body}
        return lambda: rows_then_total(('QUERY', path, {**body, 'count': 'none'}), ('QUERY', path, {**what, 'count': 'only', 'properties': NAME}))
    return lambda: call('QUERY', path, body)


STRESS_IDS = []


def load_stress_ids():
    # picked once, before any simulated user starts. The loader's own mark,
    # created_by, decides: anyone who may edit a contact can change its email
    if STRESS_IDS:
        return
    s, _, p = call('QUERY', '/v1/objects/contacts/search', {'limit': 200, 'properties': ['name', 'email', 'created_by'], 'sorts': [{'property': 'created_at', 'direction': 'desc'}],
               'filter_groups': [{'filters': [{'property': 'created_by', 'operator': 'eq', 'value': 'system:stress_test'},
                                              {'property': 'email', 'operator': 'ends_with', 'value': '@stress-test.example.com'}]}]})
    if s != 200:
        raise SystemExit(f'could not pick stress-test contacts: {s} {p[:200]!r}')
    STRESS_IDS.extend(r['id'] for r in json.loads(p)['results'])


def edit_contact():
    # edits only contacts the loader made (load_stress_ids)
    def run():
        load_stress_ids()
        rid = random.choice(STRESS_IDS)
        return call('PATCH', f'/v1/objects/contacts/{rid}', {'properties': {'job_title': f'Stress tester {random.randint(1, 9999)}'}})
    return run


CONTACT_COLS = ['name', 'owner', 'first_name', 'last_name', 'email', 'phone', 'lifecycle_stage', 'job_title']
SAMPLE_IDS = {}


def sample_id(obj):
    ids = SAMPLE_IDS.get(obj)
    if not ids:
        s, _, p = call('QUERY', f'/v1/objects/{obj}/search', {'limit': 200, 'properties': NAME, 'sorts': [{'property': 'created_at', 'direction': 'desc'}]})
        ids = SAMPLE_IDS[obj] = [r['id'] for r in json.loads(p)['results']]
    return random.choice(ids)


def record_page(obj):
    def run():
        rid = sample_id(obj)
        s1, t1, _ = call('GET', f'/v1/objects/{obj}/{rid}')
        s2, t2, _ = call('GET', f'/v1/objects/{obj}/{rid}/associations')
        s3, t3, _ = call('GET', f'/v1/objects/{obj}/{rid}/history?limit=50')
        return max(s1, s2, s3) if 0 not in (s1, s2, s3) else 0, t1 + t2 + t3, b''
    return run


def global_search(q):
    # the sidebar search box asks each object at once; the user waits for the slowest
    def run():
        res = []
        ths = [threading.Thread(target=lambda o=o: res.append(call('QUERY', f'/v1/objects/{o}/search', {'query': q, 'limit': 8, 'properties': NAME})))
               for o in ('contacts', 'companies', 'deals')]
        t = time.perf_counter()
        [x.start() for x in ths]
        [x.join() for x in ths]
        return (max(r[0] for r in res) if all(r[0] for r in res) else 0), (time.perf_counter() - t) * 1000, b''
    return run


def home_counts():
    def run():
        res = []
        ths = [threading.Thread(target=lambda o=o: res.append(call('QUERY', f'/v1/objects/{o}/search', {'limit': 1, 'properties': NAME})))
               for o in ('contacts', 'companies', 'deals')]
        t = time.perf_counter()
        [x.start() for x in ths]
        [x.join() for x in ths]
        return (max(r[0] for r in res) if all(r[0] for r in res) else 0), (time.perf_counter() - t) * 1000, b''
    return run


BUSY_IDS = []


def load_busy_ids():
    # contacts with activities, from the newest emails (picked once, before any simulated user starts)
    if BUSY_IDS:
        return
    s, _, p = call('QUERY', '/v1/objects/emails/search', {'limit': 60, 'properties': NAME, 'sorts': [{'property': 'created_at', 'direction': 'desc'}],
               'filter_groups': [{'filters': [{'property': 'message_id', 'operator': 'ends_with', 'value': '@stress-test.example.com>'}]}]})
    if s != 200:
        raise SystemExit(f'could not pick contacts with activities: {s} {p[:200]!r}')
    ids = set()
    for r in json.loads(p)['results']:
        s, _, a = call('GET', f"/v1/objects/emails/{r['id']}/associations?to_object=contacts")
        if s == 200:
            ids.update(x['record_id'] for x in json.loads(a)['results'])
    if not ids:
        raise SystemExit('no contact with stress-test emails found')
    BUSY_IDS.extend(sorted(ids))


def busy(path):
    def run():
        load_busy_ids()
        return call('GET', path.format(id=random.choice(BUSY_IDS)))
    return run


def contact_timeline():
    # what the contact page's Activity tab asks for at once; the user waits for the slowest
    load_busy_ids()
    rid = random.choice(BUSY_IDS)
    res = []
    ths = [threading.Thread(target=lambda p=p: res.append(call('GET', f'/v1/objects/contacts/{rid}/{p}')))
           for p in ('activities?limit=25', 'page-views?limit=200', 'sms-contacts')]
    t = time.perf_counter()
    [x.start() for x in ths]
    [x.join() for x in ths]
    return (max(r[0] for r in res) if all(r[0] for r in res) else 0), (time.perf_counter() - t) * 1000, b''


def log_call():
    # a finished call typed in by hand: nothing is dialed. cleanup.sql finds it by its name
    load_busy_ids()
    s, ms, p = call('POST', '/v1/objects/calls', {
        'properties': {'name': f'Stress test logged call {random.randint(1, 999999)}', 'call_type': 'call', 'direction': 'outbound', 'status': 'completed',
                       'started_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'duration_seconds': 120, 'body': 'Logged by the stress test.'},
        'associations': [{'object': 'contacts', 'id': random.choice(BUSY_IDS)}]})
    return (200 if s == 201 else s), ms, p


def at_once(calls):
    # requests a page sends together; the user waits for the slowest
    res = []
    ths = [threading.Thread(target=lambda c=c: res.append(call(*c))) for c in calls]
    t = time.perf_counter()
    [x.start() for x in ths]
    [x.join() for x in ths]
    bad = next((r for r in res if r[0] != 200), None)
    return (bad[0] if bad else 200), (time.perf_counter() - t) * 1000, (bad[2] if bad else b'')


def table_page(obj, **body):
    # a built-in table: its saved views and labels, then the rows
    def run():
        s1, t1, p1 = at_once([('GET', f'/v1/ui/views?object={obj}', None), ('GET', f'/v1/association-labels?object={obj}', None)])
        s2, t2, p2 = call('QUERY', f'/v1/objects/{obj}/search', {'limit': 50, **body})
        return (s1 if s1 != 200 else s2), t1 + t2, (p1 if s1 != 200 else p2)
    return run


def home_page():
    owner = {'property': 'owner', 'operator': 'in', 'values': [random.choice(OWNERS)]}
    return at_once([
        ('QUERY', '/v1/objects/tasks/search', {'filter_groups': [{'filters': [owner, {'property': 'status', 'operator': 'not_in', 'values': ['completed']}]}],
                                               'sorts': [{'property': 'due_at', 'direction': 'asc'}], 'limit': 8, 'properties': ['name', 'due_at', 'status', 'priority']}),
        ('QUERY', '/v1/objects/deals/search', {'filter_groups': [{'filters': [owner, {'property': 'stage', 'operator': 'not_in', 'values': ['closed_won', 'closed_lost']}]}],
                                               'sorts': [{'property': 'close_date', 'direction': 'asc'}], 'limit': 100, 'properties': ['name', 'amount', 'stage', 'currency', 'close_date']}),
        ('GET', '/v1/me/mentions?unread=1', None)]
        + [('QUERY', f'/v1/objects/{o}/search', {'limit': 1, 'properties': NAME}) for o in ('contacts', 'companies', 'deals', 'tasks')])


def list_page():
    # the "All contacts" list every new CRM starts with
    s, t1, p = call('GET', '/v1/objects/lists/0000000001')
    if s != 200:
        return s, t1, p
    path = '/v1/lists/0000000001/records?properties='
    s, t2, p = (call('GET', path + 'name,email,phone,owner,created_at&limit=50') if OLD_COUNT else
                rows_then_total(('GET', path + 'name,email,phone,owner,created_at&limit=50&count=none', None), ('GET', path + 'name&count=only', None)))
    return s, t1 + t2, p


def open_view(slug, queries):
    # a custom view: its code and the viewer's settings, then its queries together
    s1, t1, p1 = at_once([('GET', f'/v1/views/{slug}', None), ('GET', f'/v1/views/{slug}/settings', None)])
    if s1 != 200:
        return s1, t1, p1
    s2, t2, p2 = at_once([('POST', f'/v1/views/{slug}/queries/{n}', {'params': params}) for n, params in queries.items()])
    return s2, t1 + t2, p2


def builtin_prospecting():
    who = {'mode': 'id', 'oid': random.choice(OWNERS)}
    today = time.gmtime()

    def first(months):
        y, m = divmod(today.tm_year * 12 + today.tm_mon - 1 + months, 12)
        return f'{y}-{m + 1:02}-01'

    return open_view('prospecting-lead-stages', {'stages': {}, 'owners': {}, 'counts': {}, 'rows': {**who, 'stage': None}, 'metrics': {
        **who, 'qual': 'sql', 'won': 'customer', 'tz': 'America/Toronto', 'y0': f'{today.tm_year}-01-01', 'mlast': first(-1), 'mthis': first(0), 'mnext': first(1)}})


def deals_board():
    # as it opens, or narrowed to one salesperson
    return open_view('deals-board', {'stages': {}, 'options': {}, 'users': {}, 'base': {},
                                     'cards': {'pipeline': None, 'owner': random.choice([None, random.choice(OWNERS)]), 'open_only': False, 'pattern': None, 'per': 50}})


def custom_view(v):
    def run():
        values = {'days': random.choice([90, 365, 365, 700]), 'owner': random.choice(OWNERS), 'q': random.choice([None, 'acme', 'north', 'cedar', 'atlas', 'media'])}
        return open_view(v['slug'], {n: {p: values[p] for p in params_of(q)} for n, q in v['queries'].items()})
    return run


def public_call(method, path, body=None):
    # a visitor's browser: no API key
    headers = {'User-Agent': 'Mozilla/5.0 (Macintosh) Stress test', 'Origin': BASE}
    if body is not None:
        headers['Content-Type'] = 'text/plain'
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            r.read()
            return r.status
    except urllib.error.HTTPError as e:
        e.read()
        return e.code
    except Exception:
        return 0


def page_visit():
    # one landing page visit: the page's shell, its details, its HTML, then the page view
    visitor = '57e55000' + str(uuid.uuid4())[8:]  # cleanup.sql finds it by this start
    t = time.perf_counter()
    st = [public_call('GET', f'/p/page/{PAGE}'), public_call('GET', f'/v1/public/pages/{PAGE}'), public_call('GET', f'/v1/public/pages/{PAGE}/html'),
          public_call('POST', '/v1/public/track', {'visitor_id': visitor, 'landing_page': PAGE, 'url': f'{BASE}/p/page/{PAGE}?utm_source=stress', 'title': 'Stress test page'})]
    ok = st[:3] == [200, 200, 200] and st[3] == 204
    return (200 if ok else next((x for x in st if x not in (200, 204)), 0)), (time.perf_counter() - t) * 1000, repr(st).encode()


SCENARIOS = {
    'me': lambda: call('GET', '/v1/me'),
    'home_counts': home_counts(),
    # "All contacts" sorts newest first since 2026-11-27 (it sorted by phone before)
    'contacts_table_default_view': search('contacts', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}],
                                          associations=[{'object': 'companies', 'properties': NAME}]),
    'contacts_filter_company_industry': search('contacts', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}],
                                               filter_groups=[{'filters': [{'property': 'industry', 'operator': 'contains', 'value': 'software',
                                                                            'association': {'object': 'companies'}}]}]),
    'contacts_filter_first_name_cs': search('contacts', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}],
                                            filter_groups=[{'filters': [{'property': 'first_name', 'operator': 'starts_with', 'value': 'chris', 'case_sensitive': True}]}]),
    'contacts_table_newest': search('contacts', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}],
                                    associations=[{'object': 'companies', 'properties': NAME}]),
    'contacts_table_page_100': search('contacts', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}],
                                      after='NTAwMA'),  # offset 5000
    'contacts_search_smith': search('contacts', query='smith', limit=50, properties=CONTACT_COLS, sorts=[{'property': 'created_at', 'direction': 'desc'}]),
    'contacts_search_rare': search('contacts', query='wright.77', limit=50, properties=CONTACT_COLS),
    'contacts_filter_owner_stage': search('contacts', limit=50, properties=CONTACT_COLS,
                                          filter_groups=[{'filters': [{'property': 'owner', 'operator': 'in', 'values': ['0000000003']},
                                                                      {'property': 'lifecycle_stage', 'operator': 'in', 'values': ['customer']}]}]),
    'companies_table_default_view': search('companies', limit=50, properties=['name', 'domain', 'industry', 'address_city'], sorts=[{'property': 'name', 'direction': 'asc'}]),
    'companies_search_acme': search('companies', query='acme', limit=50, properties=['name', 'domain']),
    'deals_table_default_view': search('deals', limit=50, properties=['name', 'amount', 'currency', 'pipeline', 'stage', 'close_date', 'owner'],
                                       sorts=[{'property': 'created_at', 'direction': 'desc'}]),
    'global_search_acme': global_search('acme'),
    'global_search_sarah': global_search('sarah'),
    'edit_contact': edit_contact(),
    'record_page_contact': record_page('contacts'),
    'record_page_company': record_page('companies'),
}

FULL_SCENARIOS = {
    'open_app': lambda: at_once([('GET', p, None) for p in ('/v1/me', '/v1/schema', '/v1/ui/nav', '/v1/views', '/v1/ui/settings')]),
    'home_page': home_page,
    'tasks_table': table_page('tasks', properties=['name', 'status', 'priority', 'due_at', 'owner'], sorts=[{'property': 'due_at', 'direction': 'asc'}]),
    'record_page_deal': record_page('deals'),
    'list_page': list_page,
    'builtin_deals_board': deals_board,
    'builtin_reporting': lambda: open_view('reporting', {'counts': {}, 'money_by_currency': {}, 'won_by_month': {}, 'open_deals_by_stage': {}, 'top_open_deals': {'limit': 10}}),
    'builtin_prospecting': builtin_prospecting,
    'contact_timeline': contact_timeline,
    'contact_timeline_search': busy('/v1/objects/contacts/{id}/activities?limit=25&q=proposal'),
    'contact_text_thread': busy('/v1/contacts/{id}/sms'),
    'emails_table_newest': search('emails', limit=50, properties=['name', 'direction', 'status', 'from_address', 'to_addresses', 'sent_at', 'owner'],
                                  sorts=[{'property': 'sent_at', 'direction': 'desc'}]),
    'calls_table_newest': search('calls', limit=50, properties=['name', 'call_type', 'status', 'started_at', 'duration_seconds', 'owner'],
                                 sorts=[{'property': 'started_at', 'direction': 'desc'}]),
    'meetings_by_owner': search('calls', limit=50, properties=['name', 'started_at', 'owner'], sorts=[{'property': 'started_at', 'direction': 'desc'}],
                                filter_groups=[{'filters': [{'property': 'call_type', 'operator': 'in', 'values': ['meeting']},
                                                            {'property': 'owner', 'operator': 'in', 'values': ['0000000003']}]}]),
    'log_call': log_call,
    'landing_page_visit': page_visit,
}
for _v in VIEWS:
    FULL_SCENARIOS['view_' + _v['slug'][len('stress-'):].replace('-', '_')] = custom_view(_v)
if FULL:
    SCENARIOS.update(FULL_SCENARIOS)

# what a typical user does, weighted
MIX = [('contacts_table_newest', 20), ('contacts_table_default_view', 10), ('contacts_search_smith', 10), ('global_search_sarah', 10),
       ('record_page_contact', 20), ('record_page_company', 10), ('deals_table_default_view', 10), ('companies_table_default_view', 5),
       ('home_counts', 5), ('contacts_filter_company_industry', 5), ('contacts_filter_first_name_cs', 5), ('edit_contact', 10)]
if FULL:
    # landing page visits are not a user's action: page_traffic sends them beside the users
    MIX += [('contact_timeline', 30), ('contact_timeline_search', 3), ('contact_text_thread', 10), ('emails_table_newest', 5),
            ('calls_table_newest', 5), ('meetings_by_owner', 5), ('log_call', 10),
            ('open_app', 10), ('home_page', 15), ('tasks_table', 5), ('record_page_deal', 10), ('list_page', 3),
            ('builtin_reporting', 4), ('builtin_prospecting', 4), ('builtin_deals_board', 4)]
    # salespeople keep their own pages open all day; reports are looked at now and then
    MIX += [('view_' + v['slug'][len('stress-'):].replace('-', '_'), 6 if v['kind'] == 'sales' else 2) for v in VIEWS]
if SALES:
    # reps work from their dashboards and open records from there; plain tables are the exception
    _sales = {'contacts_table_newest': 6, 'contacts_table_default_view': 3, 'contacts_search_smith': 6, 'deals_table_default_view': 4,
              'companies_table_default_view': 2, 'contacts_filter_company_industry': 2, 'contacts_filter_first_name_cs': 2,
              'emails_table_newest': 1, 'calls_table_newest': 1, 'meetings_by_owner': 1, 'tasks_table': 2, 'list_page': 1,
              'builtin_prospecting': 12, 'builtin_deals_board': 10, 'builtin_reporting': 4,
              'log_call': 2}  # about 1.2 calls an hour each, at 240 actions an hour
    _sales.update({'view_' + v['slug'][len('stress-'):].replace('-', '_'): 18 if v['kind'] == 'sales' else 3 for v in VIEWS})
    MIX = [(n, _sales.get(n, w)) for n, w in MIX]

SKIP = set(filter(None, os.environ.get('PCRM_SKIP', '').split(',')))
if SKIP - {n for n, _ in MIX}:
    raise SystemExit(f'PCRM_SKIP: not in the mix: {sorted(SKIP - {n for n, _ in MIX})}')
MIX = [(n, w) for n, w in MIX if n not in SKIP]


def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


def single(runs=5, only=None):
    for name, fn in SCENARIOS.items():
        if only and name not in only:
            continue
        times, statuses = [], []
        for _ in range(runs):
            s, ms, body = fn()
            times.append(ms)
            statuses.append(s)
        bad = [s for s in statuses if s != 200]
        print(f'{name:32} median {statistics.median(times):8.0f} ms  min {min(times):7.0f}  max {max(times):7.0f}' +
              (f'  ERRORS {bad} {body[:200]!r}' if bad else ''), flush=True)


class Calls:
    """Recorded calls being transcribed on the server, by the CRM's own speech code (calls_load.mjs)."""
    def __init__(self, host):
        here = os.path.dirname(os.path.abspath(__file__))
        self.per_50 = float(os.environ.get('PCRM_CALLS_PER_50', '60'))
        audio = f'/tmp/stress-call-{uuid.uuid4()}.mp3'
        with open(os.environ['PCRM_CALL_AUDIO'], 'rb') as f:
            subprocess.run(self.remote(host, ['sh', '-c', f'cat > {audio}']), stdin=f, check=True)
        code = open(os.path.join(here, 'calls_load.mjs')).read()
        env = f'STRESS_AUDIO={audio}'
        if os.environ.get('PCRM_CALLS_LOCAL'):  # this checkout's speech code, before it is released
            src = f'/tmp/stress-src-{uuid.uuid4()}'
            files = {'package.json': '{"type":"module"}', **{n: open(os.path.join(here, '../../api/src/calling', n)).read() for n in ('speech.ts', 'pace.ts')}}
            for n, text in files.items():
                subprocess.run(self.remote(host, ['sh', '-c', f'mkdir -p {src} && cat > {src}/{n}']), input=text, text=True, check=True)
            env = f'STRESS_AUDIO={audio} -e STRESS_SRC={src}'
        self.p = subprocess.Popen(self.remote(host, ['node', '--import', 'tsx', '--input-type=module', '-e', code], env=env),
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        first = json.loads(self.p.stdout.readline() or '{"error": "calls_load.mjs did not start"}')
        if 'error' in first:
            raise SystemExit(f'PCRM_CALLS: {first["error"]}')
        print(f'transcribing calls of 2 to 20 minutes, around 8, {self.per_50:g} an hour for every 50 users', flush=True)

    @staticmethod
    def remote(host, args, env=None):
        return ['ssh', '-o', 'BatchMode=yes', host, 'docker exec -i ' + (f'-e {env} ' if env else '') + 'pc-api ' + shlex.join(args)]

    def rate(self, users):
        self.hourly = users * self.per_50 / 50
        print(f'rate {self.hourly}', file=self.p.stdin, flush=True)

    def report(self):
        print('report', file=self.p.stdin, flush=True)
        r = json.loads(self.p.stdout.readline())
        pace = r['pace']  # seconds of work for a second of call, over the whole run
        print(f"  call transcripts: {r['arrived']} came in, {r['finished']} finished, {r['failed']} failed, {r['waiting']} ({r['waiting_minutes']} minutes of calls) not finished at the end"
              + (f"; an 8 minute call takes {pace * 480:.0f} s, so {self.hourly:g} calls an hour need {pace * 480 * self.hourly / 36:.0f}% of the time there is" if pace else '')
              + (f", waited {r['short']} times for memory" if r['short'] else ''))
        print('    ' + ', '.join(f"{c['minutes']} min in {c['took']} s ({c['words']} words)" for c in r['calls']), flush=True)

    def close(self):
        self.p.stdin.close()
        self.p.wait(60)


CALLS = None


def concurrent(users, seconds, think=(0.5, 2.0), warmup=0):
    names = [n for n, w in MIX for _ in range(w)]
    t0 = time.time()
    stop = t0 + warmup + seconds
    measure_from = t0 + warmup
    lock = threading.Lock()
    results = []  # (name, status, ms)

    def user():
        # spread the first actions over one think period, so users do not all start at once
        time.sleep(random.uniform(0, think[1]))
        while time.time() < stop:
            n = random.choice(names)
            started = time.time()
            s, ms, _ = SCENARIOS[n]()
            if started >= measure_from:
                with lock:
                    results.append((n, s, ms))
            time.sleep(random.uniform(*think))

    def visitors(per_minute):
        # visits start on time even when the server is slow, as real ones do
        def one():
            started = time.time()
            s, ms, _ = page_visit()
            if started >= measure_from:
                with lock:
                    visits.append((s, ms))
        nxt = time.time()
        while nxt < stop:
            time.sleep(max(0, nxt - time.time()))
            th = threading.Thread(target=one, daemon=True)
            th.start()
            open_visits.append(th)
            nxt += 60 / per_minute

    visits, open_visits = [], []
    for o in ('contacts', 'companies'):
        sample_id(o)
    load_stress_ids()
    if FULL:
        load_busy_ids()
    # the clock starts once the ids above are picked
    t0 = time.time()
    stop, measure_from = t0 + warmup + seconds, t0 + warmup
    per_minute = float(os.environ.get('PCRM_PAGE_VISITS', '9')) if FULL else 0
    ths = [threading.Thread(target=user, daemon=True) for _ in range(users)]
    if per_minute:
        ths.append(threading.Thread(target=visitors, args=(per_minute,), daemon=True))
    if CALLS:
        CALLS.rate(users)
    [t.start() for t in ths]
    [t.join() for t in ths]
    [t.join() for t in open_visits]
    dur = time.time() - measure_from
    ok = [r for r in results if r[1] == 200]
    errs = [r for r in results if r[1] != 200]
    all_ms = [r[2] for r in ok]
    print(f'users={users} duration={dur:.0f}s actions={len(results)} ({len(results) / dur:.1f}/s) errors={len(errs)} '
          f'p50={pct(all_ms, 50):.0f}ms p95={pct(all_ms, 95):.0f}ms max={max(all_ms):.0f}ms' if all_ms else f'users={users} no successes, errors={len(errs)}')
    by = {}
    for n, s, ms in results:
        by.setdefault(n, []).append((s, ms))
    for n, xs in sorted(by.items()):
        good = [ms for s, ms in xs if s == 200]
        e = [s for s, _ in xs if s != 200]
        print(f'  {n:32} n={len(xs):4} p50={pct(good, 50) if good else 0:7.0f} p95={pct(good, 95) if good else 0:7.0f}' + (f' errors={sorted(set(e))}x{len(e)}' if e else ''))
    if visits:
        good = [ms for s, ms in visits if s == 200]
        bad = [s for s, _ in visits if s != 200]
        print(f'  {"landing page visits (public)":32} n={len(visits):4} p50={pct(good, 50) if good else 0:7.0f} p95={pct(good, 95) if good else 0:7.0f}'
              + (f' errors={sorted(set(bad))}x{len(bad)}' if bad else ''))
    if CALLS:
        CALLS.report()
    sys.stdout.flush()
    return (pct(all_ms, 95) if all_ms else float('inf')), (len(errs) / len(results) if results else 1.0)


def ramp(steps, seconds):
    # a realistic user acts about every 15 s (the README's definition of a concurrent user)
    for users in steps:
        print(f'--- {time.strftime("%H:%M:%S")} step: {users} users', flush=True)
        p95, err = concurrent(users, seconds, think=(10.0, 20.0), warmup=30)
        if p95 > 2000 or err > 0.01:
            print(f'stopped at {users} users: p95 {p95:.0f} ms, {err:.1%} failed', flush=True)
            return
    print('every step stayed under p95 2 s and 1% failures', flush=True)


if __name__ == '__main__':
    mode = sys.argv[1] if len(sys.argv) > 1 else 'single'
    if mode == 'single':
        single(only=sys.argv[2:] or None)
        sys.exit()
    if os.environ.get('PCRM_CALLS'):
        CALLS = Calls(os.environ['PCRM_CALLS'])
    try:
        if mode == 'ramp':
            ramp([int(x) for x in sys.argv[2].split(',')], int(sys.argv[3]))
        else:
            concurrent(int(sys.argv[2]), int(sys.argv[3]))
    finally:
        if CALLS:
            CALLS.close()
