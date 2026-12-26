import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyRequest } from 'fastify';
import { logSafeRequest } from './log-redact.js';

const logged = (url: string) => logSafeRequest({ method: 'GET', url, hostname: 'crm.example.com', ip: '192.0.2.1' } as FastifyRequest).url;

test('secrets in public paths are not logged', () => {
  for (const [url, out] of [
    ['/v1/public/booking/manage/SECRET', '/v1/public/booking/manage/[hidden]'],
    ['/v1/public/booking/manage/SECRET/cancel', '/v1/public/booking/manage/[hidden]/cancel'],
    ['/v1/public/booking/manage/SECRET/slots?from=1', '/v1/public/booking/manage/[hidden]/slots?…'],
    ['/v1/public/sign/SECRET/pdf', '/v1/public/sign/[hidden]/pdf'],
    ['/v1/public/quotes/SECRET', '/v1/public/quotes/[hidden]'],
    ['/v1/public/invoices/SECRET', '/v1/public/invoices/[hidden]'],
    ['/v1/public/unsubscribe/SECRET', '/v1/public/unsubscribe/[hidden]'],
    ['/v1/public/forms/contact-us/submissions/SECRET', '/v1/public/forms/contact-us/submissions/[hidden]'],
    ['/v1/public/m/c/SECRET/2', '/v1/public/m/c/[hidden]/2'],
    ['/v1/hooks/SECRET', '/v1/hooks/[hidden]'],
    ['/files/SECRET/plan.pdf', '/files/[hidden]/plan.pdf']
  ]) assert.equal(logged(url), out);
});

test('other paths are logged whole', () => {
  for (const url of ['/v1/public/booking/intro-call/slots', '/v1/public/forms/contact-us/submissions', '/v1/files/0123456789/raw', '/v1/objects/contacts/0123456789']) {
    assert.equal(logged(url), url);
  }
});
