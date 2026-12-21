import { WclfError } from "./errors.ts";
import type { Upstream } from "./upstream.ts";

export const INTROSPECTION_QUERY = `query WclfIntrospection {
  __schema {
    queryType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: true) {
        name
        description
        args {
          name
          description
          type { ...TypeRef }
          defaultValue
        }
        type { ...TypeRef }
        isDeprecated
        deprecationReason
      }
      inputFields {
        name
        description
        type { ...TypeRef }
        defaultValue
      }
      enumValues(includeDeprecated: true) {
        name
        description
        isDeprecated
        deprecationReason
      }
    }
  }
}
fragment TypeRef on __Type {
  kind
  name
  ofType {
    kind
    name
    ofType {
      kind
      name
      ofType {
        kind
        name
        ofType {
          kind
          name
          ofType {
            kind
            name
          }
        }
      }
    }
  }
}`;

interface SchemaTypeRef {
  kind: string;
  name: string | null;
  ofType?: SchemaTypeRef | null;
}

interface SchemaArg {
  name: string;
  description?: string | null;
  type: SchemaTypeRef;
  defaultValue?: string | null;
}

interface SchemaField {
  name: string;
  description?: string | null;
  args?: SchemaArg[];
  type: SchemaTypeRef;
  isDeprecated?: boolean;
  deprecationReason?: string | null;
}

interface SchemaEnumValue {
  name: string;
  description?: string | null;
  isDeprecated?: boolean;
  deprecationReason?: string | null;
}

export interface SchemaType {
  kind: string;
  name: string;
  description?: string | null;
  fields?: SchemaField[] | null;
  inputFields?: SchemaArg[] | null;
  enumValues?: SchemaEnumValue[] | null;
}

interface IntrospectionPayload {
  __schema: {
    queryType: { name: string };
    types: SchemaType[];
  };
}

function formatTypeRef(ref: SchemaTypeRef | null | undefined): string {
  if (!ref) return "Unknown";
  if (ref.kind === "NON_NULL") return `${formatTypeRef(ref.ofType)}!`;
  if (ref.kind === "LIST") return `[${formatTypeRef(ref.ofType)}]`;
  return ref.name ?? "Unknown";
}

function compactDesc(desc: string | null | undefined, maxLen = 160): string | undefined {
  if (!desc) return undefined;
  const flat = desc.replace(/\s+/g, " ").trim();
  if (!flat) return undefined;
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 3)}...` : flat;
}

const MAX_SEARCH_MATCHES = 50;

export async function inspectSchema(
  upstream: Upstream,
  args: { type_name?: string; search?: string; use_user_auth?: boolean },
): Promise<unknown> {
  const data = (await upstream.execute({
    tool: "wclf_schema",
    query: INTROSPECTION_QUERY,
    cacheTier: "static",
    useUserAuth: args.use_user_auth,
  })) as IntrospectionPayload;

  const schema = data.__schema;
  const types = schema.types.filter((t) => !t.name.startsWith("__"));
  const byName = new Map(types.map((t) => [t.name, t]));

  if (args.type_name) {
    const exact = byName.get(args.type_name);
    if (!exact) {
      const lower = args.type_name.toLowerCase();
      const ci = types.find((t) => t.name.toLowerCase() === lower);
      if (!ci) {
        throw new WclfError({
          code: "not_found",
          message: `GraphQL type '${args.type_name}' was not found in the Forever schema.`,
          hint: "Try wclf_schema with search to find matching type names.",
        });
      }
      return formatTypeDetails(ci);
    }
    return formatTypeDetails(exact);
  }

  if (args.search) {
    const needle = args.search.toLowerCase();
    const matches: Array<Record<string, unknown>> = [];
    for (const t of types) {
      if (matches.length >= MAX_SEARCH_MATCHES) break;
      if (t.name.toLowerCase().includes(needle)) {
        matches.push({
          match: "type",
          type: t.name,
          kind: t.kind,
          description: compactDesc(t.description),
        });
      }
      for (const f of t.fields ?? []) {
        if (matches.length >= MAX_SEARCH_MATCHES) break;
        if (f.name.toLowerCase().includes(needle)) {
          const argStr = (f.args ?? [])
            .map((a) => `${a.name}: ${formatTypeRef(a.type)}`)
            .join(", ");
          matches.push({
            match: "field",
            type: t.name,
            field: f.name,
            signature: `${f.name}${argStr ? `(${argStr})` : ""}: ${formatTypeRef(f.type)}`,
            description: compactDesc(f.description),
          });
        }
      }
      for (const e of t.enumValues ?? []) {
        if (matches.length >= MAX_SEARCH_MATCHES) break;
        if (e.name.toLowerCase().includes(needle)) {
          matches.push({
            match: "enum_value",
            type: t.name,
            value: e.name,
            description: compactDesc(e.description),
          });
        }
      }
    }
    return {
      search: args.search,
      count: matches.length,
      truncated: matches.length >= MAX_SEARCH_MATCHES,
      matches,
    };
  }

  // Default: compact summary of root Query fields
  const queryType = byName.get(schema.queryType.name);
  return {
    query_type: schema.queryType.name,
    total_types: types.length,
    root_fields: (queryType?.fields ?? []).map((f) => ({
      name: f.name,
      type: formatTypeRef(f.type),
      description: compactDesc(f.description),
    })),
  };
}

function formatTypeDetails(t: SchemaType): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: t.name,
    kind: t.kind,
  };
  const desc = compactDesc(t.description, 400);
  if (desc) out.description = desc;

  if (t.fields && t.fields.length > 0) {
    out.fields = t.fields.map((f) => {
      const entry: Record<string, unknown> = {
        name: f.name,
        type: formatTypeRef(f.type),
      };
      if (f.args && f.args.length > 0) {
        entry.args = f.args.map((a) => `${a.name}: ${formatTypeRef(a.type)}`);
      }
      const fDesc = compactDesc(f.description, 200);
      if (fDesc) entry.description = fDesc;
      if (f.isDeprecated) entry.deprecated = true;
      return entry;
    });
  }

  if (t.inputFields && t.inputFields.length > 0) {
    out.input_fields = t.inputFields.map((a) => ({
      name: a.name,
      type: formatTypeRef(a.type),
      description: compactDesc(a.description, 200),
    }));
  }

  if (t.enumValues && t.enumValues.length > 0) {
    out.enum_values = t.enumValues.map((e) => e.name);
  }

  return out;
}
