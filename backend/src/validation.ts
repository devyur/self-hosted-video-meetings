/**
 * Request validation (#4): Fastify's built-in JSON-schema validation (Ajv), and the sentences
 * people see when it refuses a request.
 *
 * The convention for every endpoint:
 *
 * - **Route schemas check shape only**: required fields, types, no unknown fields
 *   (`additionalProperties: false`), enums.
 * - **Lengths, ranges and trimming are checked by the shared rules** (`shared/rules.ts`)
 *   after validation, through `unwrap()`. The frontend's mock runs the same rules, so the
 *   server and the mock give the same message for the same input. For example, a 61-character
 *   display name is refused by `checkDisplayName`, not by a `maxLength` in the schema.
 *
 * The messages below still cover `minLength`, `maximum` and the rest, so a schema that uses
 * them anyway never shows Ajv's own wording.
 */
import type { FastifyInstance } from 'fastify';
import { ApiError } from './errors.js';

/**
 * Ajv options, passed through Fastify's `ajv.customOptions`. Both differ from Fastify's
 * defaults on purpose:
 *
 * - `coerceTypes: false`: Fastify turns `"4"` into `4` by default. The contract says
 *   `maxParticipants` is an integer, and the mock refuses a string, so the server must too.
 *   Path parameters and query strings, which are always text, are converted by
 *   `coerceTextValues` below instead, so only they are.
 * - `removeAdditional: false`: Fastify silently drops unknown fields by default, which with
 *   `additionalProperties: false` (as in `openapi.yaml`) hides client mistakes such as a
 *   misspelled field. With this off, an unknown field is refused.
 */
export const AJV_OPTIONS = {
  coerceTypes: false,
  removeAdditional: false,
} as const;

/** The parts of an Ajv `ErrorObject` the messages use. */
export interface SchemaError {
  keyword: string;
  instancePath: string;
  params: Record<string, unknown>;
}

export const BODY_NOT_OBJECT_MESSAGE = 'The request body must be a JSON object.';

/**
 * One sentence for the first validation error, naming the field by its JSON name. `schema`
 * is the schema that was checked (the route's body schema, say); it is only used to name the
 * accepted fields when too few were sent (`minProperties`).
 */
export function describeSchemaError(error: SchemaError, schema?: unknown): string {
  const path = fieldPath(error.instancePath);
  const { params } = error;

  if (error.keyword === 'minProperties') {
    const names = propertyNamesAt(schema, error.instancePath).map((name) => `"${name}"`);
    const limit = Number(params.limit);
    if (limit === 1 && names.length > 0) {
      return path ? `"${path}" needs at least one of ${orList(names)}.` : `Send at least one of ${orList(names)}.`;
    }
    const fields = `${String(params.limit)} ${limit === 1 ? 'field' : 'fields'}`;
    return path ? `"${path}" needs at least ${fields}.` : `Send at least ${fields}.`;
  }

  if (error.keyword === 'required') {
    return `Add "${join(path, String(params.missingProperty))}".`;
  }
  if (error.keyword === 'additionalProperties') {
    return `"${join(path, String(params.additionalProperty))}" isn't an accepted field.`;
  }
  if (!path) {
    // The body itself (or the whole query string) has the wrong shape.
    return error.keyword === 'type' && typeList(params.type).includes('object')
      ? BODY_NOT_OBJECT_MESSAGE
      : "The request isn't valid.";
  }

  const field = `"${path}"`;
  switch (error.keyword) {
    case 'type':
      return `${field} must be ${typeList(params.type).map(describeType).join(' or ')}.`;
    case 'enum':
      return `${field} must be ${orList((params.allowedValues as unknown[]).map(show))}.`;
    case 'const':
      return `${field} must be ${show(params.allowedValue)}.`;
    case 'minLength':
      return `${field} must be at least ${characters(params.limit)}.`;
    case 'maxLength':
      return `${field} can be up to ${characters(params.limit)}.`;
    case 'minimum':
      return `${field} must be at least ${String(params.limit)}.`;
    case 'maximum':
      return `${field} can be at most ${String(params.limit)}.`;
    case 'exclusiveMinimum':
      return `${field} must be more than ${String(params.limit)}.`;
    case 'exclusiveMaximum':
      return `${field} must be less than ${String(params.limit)}.`;
    case 'multipleOf':
      return `${field} must be a multiple of ${String(params.multipleOf)}.`;
    case 'minItems':
      return `${field} must have at least ${String(params.limit)} items.`;
    case 'maxItems':
      return `${field} can have up to ${String(params.limit)} items.`;
    case 'uniqueItems':
      return `${field} can't contain the same item twice.`;
    default:
      // pattern, format and anything else: no detail that would only make sense to developers.
      return `${field} isn't in the right format.`;
  }
}

/** The `properties` names of the object schema at a JSON pointer, or [] if unknown. */
function propertyNamesAt(schema: unknown, instancePath: string): string[] {
  let current = schema as JsonSchemaLike | undefined;
  for (const part of instancePath.split('/').slice(1)) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    current = current?.properties?.[key] as JsonSchemaLike | undefined;
  }
  const properties = current?.properties;
  return properties && typeof properties === 'object' ? Object.keys(properties) : [];
}

/** `/media/kind` → `media.kind`. JSON pointers escape `/` as `~1` and `~` as `~0`. */
function fieldPath(instancePath: string): string {
  return instancePath
    .split('/')
    .slice(1)
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .join('.');
}

function join(path: string, name: string): string {
  return path ? `${path}.${name}` : name;
}

function typeList(type: unknown): string[] {
  return Array.isArray(type) ? type.map(String) : String(type).split(',');
}

const TYPE_WORDS: Record<string, string> = {
  string: 'text',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
  object: 'an object',
  array: 'a list',
  null: 'empty (null)',
};

function describeType(type: string): string {
  return TYPE_WORDS[type] ?? 'a different type';
}

function show(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function orList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

function characters(limit: unknown): string {
  return `${String(limit)} ${limit === 1 ? 'character' : 'characters'}`;
}

/* ---------- path parameters and query strings ---------- */

type JsonSchemaLike = { type?: unknown; properties?: Record<string, { type?: unknown } | undefined> };

/**
 * Path parameters and query-string values always arrive as text, so with `coerceTypes` off
 * an `integer` query parameter could never be valid. Before validation, this converts a
 * text value to the type its schema property declares, when the text is exactly that type
 * (`"4"` → 4, `"true"` → true); anything else is left as text, so the schema refuses it with
 * the usual sentence. Bodies are never converted. Only top-level properties with a single
 * `type` are handled (`{ type: 'object', properties: { n: { type: 'integer' } } }`).
 */
export function coerceTextValues(schema: unknown, values: unknown): void {
  const properties = (schema as JsonSchemaLike | undefined)?.properties;
  if (!properties || typeof values !== 'object' || values === null) return;
  const record = values as Record<string, unknown>;
  for (const [key, property] of Object.entries(properties)) {
    const text = record[key];
    if (typeof text !== 'string' || !Object.hasOwn(record, key)) continue;
    const type = property?.type;
    if (type === 'integer' && /^-?\d+$/.test(text)) record[key] = Number(text);
    else if (type === 'number' && /^-?\d+(?:\.\d+)?$/.test(text)) record[key] = Number(text);
    else if (type === 'boolean' && (text === 'true' || text === 'false')) record[key] = text === 'true';
  }
}

/** The charset a `Content-Type` names, lower-cased, or undefined when it names none. */
export function charsetOf(contentType: string | undefined): string | undefined {
  const match = contentType ? /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType) : null;
  return match ? match[1].toLowerCase() : undefined;
}

/**
 * Installed by `createApp`: converts path parameters and query strings (above), and
 * refuses a body that says it isn't UTF-8 (`application/json; charset=utf-16`), since the
 * JSON parser always reads UTF-8.
 */
export function installValidation(app: FastifyInstance): void {
  app.addHook('preValidation', async (request) => {
    const charset = charsetOf(request.headers['content-type']);
    if (request.body !== undefined && charset !== undefined && charset !== 'utf-8' && charset !== 'utf8') {
      throw new ApiError('invalid_input', 'Send the request body as UTF-8 JSON.');
    }
    const schema = request.routeOptions.schema;
    if (!schema) return;
    coerceTextValues(schema.params, request.params);
    coerceTextValues(schema.querystring, request.query);
  });
}
