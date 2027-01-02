# Database setup image (ghcr.io/profitpad-inc/profitpad-crm-migrate): the
# bootstrap, the migrations and a few admin commands, run against the db
# service over the network. docker-compose starts it on every "up"; it applies
# whatever is new and exits, and the API waits for it. See entrypoint.sh.
# With the tools of both Postgres versions an install can be on: entrypoint.sh
# uses those of the server it talks to (an older pg_dump refuses a newer server,
# and a newer pg_restore sends settings an older one does not know).
# Both images on the same Debian release, so the copied tools find their libraries.
FROM postgres:18-trixie
COPY --from=postgres:15-trixie /usr/lib/postgresql/15/bin /usr/lib/postgresql/15/bin
COPY migrate.sh vacuum.sh entrypoint.sh /pcrm-db/
COPY bootstrap /pcrm-db/bootstrap
COPY migrations /pcrm-db/migrations
RUN chmod 755 /pcrm-db/migrate.sh /pcrm-db/vacuum.sh /pcrm-db/entrypoint.sh
USER postgres
ENTRYPOINT ["/pcrm-db/entrypoint.sh"]
CMD ["migrate"]
