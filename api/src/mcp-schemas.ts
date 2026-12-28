import type { McpServer } from '@modelcontextprotocol/server';
import type * as z from 'zod/v4';
import { readingRequest } from './registry.js';

// The MCP server is built again for every request (mcp.ts buildServer), since
// what it offers depends on the caller. Making the 190 or so input schemas was
// most of that work, so each is made once and shared.

type Input = z.ZodObject;
type JsonSchemas = { input: (o: unknown) => unknown; output: (o: unknown) => unknown };

let inputs = new Map<string, Input>();
let extended = new WeakMap<Input, Input>();

// The input schema of a tool, made on first use. It is shared by every caller:
// a schema that says something else to some callers must name that in variant.
// (mcp-schemas.test.ts compares what each kind of caller gets.)
export function toolInput<T extends Input>(tool: string, make: () => T, variant = ''): T {
  const key = `${tool}|${variant}`;
  let schema = inputs.get(key);
  if (!schema) inputs.set(key, schema = listedOnce(make()));
  return schema as T;
}

// A tool's schema with more arguments (mcp-usage.ts), also made once.
export function extendInput(schema: Input, shape: z.ZodRawShape): Input {
  let more = extended.get(schema);
  if (!more) extended.set(schema, more = listedOnce(schema.extend(shape)));
  return more;
}

// for the tests: start over, as after a restart
export function forgetToolInputs(): void {
  inputs = new Map();
  extended = new WeakMap();
}

// tools/list turns every schema into JSON Schema; that is done once too.
function listedOnce<T extends Input>(schema: T): T {
  const standard = (schema as unknown as { '~standard': { jsonSchema?: JsonSchemas } })['~standard'];
  const json = standard.jsonSchema;
  if (!json) return schema;
  let listed: unknown;
  Object.defineProperty(schema, '~standard', {
    value: { ...standard, jsonSchema: { ...json, input: (o: unknown) => (listed ??= shortSchema(json.input(o))) } }
  });
  return schema;
}

// Without what no client needs and an AI would have to read: the dialect line,
// "keys are text", and the largest whole number as a limit.
export function shortSchema(node: unknown, names = false): unknown {
  if (Array.isArray(node)) return node.map((x) => shortSchema(x));
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    // names: these keys are the tool's own argument names
    if (!names) {
      if (key === '$schema') continue;
      if (key === 'propertyNames' && JSON.stringify(value) === '{"type":"string"}') continue;
      if ((key === 'maximum' || key === 'minimum') && Math.abs(value as number) === Number.MAX_SAFE_INTEGER) continue;
    }
    // example and default values stay as they are
    out[key] = key === 'enum' || key === 'const' || key === 'default' ? value : shortSchema(value, key === 'properties' && !names);
  }
  return out;
}

// Tools that change nothing, themselves or through what they call: they ask
// for the schema version once, like the reads of the REST API (registry.ts).
// Named one by one; a tool left out only asks more often.
const ONLY_READS = new Set([
  'list_objects', 'describe_object', 'get_object_list_config', 'get_object_create_form', 'search_records', 'get_record',
  'show_record', 'show_records', 'show_chart', 'get_list_records', 'view_guide', 'list_views', 'get_view'
]);

// Which tools this server really registers. A call needs only the tool it
// names. Returns whether that tool was registered: if not, the caller is not
// offered it, and the full server says so.
export function chooseTools(server: McpServer, only: string | null): () => boolean {
  type Handler = (...args: unknown[]) => unknown;
  type Register = (name: string, config: unknown, handler: Handler) => unknown;
  const register = server.registerTool.bind(server) as unknown as Register;
  let found = false;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => {
    if (only !== null && name !== only) return undefined;
    found = true;
    return register(name, config, ONLY_READS.has(name) ? (...args) => reading(() => handler(...args)) : handler);
  };
  return () => found;
}

async function reading(work: () => unknown): Promise<unknown> {
  let result: unknown;
  const end = readingRequest(true, () => { result = (async () => work())(); });
  try {
    return await result;
  } finally {
    end();
  }
}
