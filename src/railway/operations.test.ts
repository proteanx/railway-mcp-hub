import { readFileSync } from 'node:fs';
import {
  buildSchema,
  getNamedType,
  isScalarType,
  Kind,
  type OperationDefinitionNode,
  parse,
  TypeInfo,
  validate,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { describe, expect, it } from 'vitest';
import * as operations from './operations.ts';
import { isOperation, type Operation } from './operations.ts';

/** Railway's schema, as `pnpm schema:update` last captured it. */
// Railway's schema breaks one rule of the GraphQL spec (a deprecated `Team.id`
// implements the undeprecated `Node.id`), which graphql-js would refuse; the
// test checks our documents against it, not the schema itself.
const schema = buildSchema(
  readFileSync(new URL('../../test/fixtures/railway-schema.graphql', import.meta.url), 'utf8'),
  { assumeValid: true },
);

/** Scalars that carry a plain value; every other scalar is an opaque blob. */
const PLAIN_SCALARS = new Set(['String', 'Int', 'Float', 'Boolean', 'ID', 'DateTime', 'BigInt']);
/** Scalars whose values are variable values. */
const VARIABLE_VALUE_SCALARS = new Set(['EnvironmentVariables']);
/** Fields that are never selected, whatever an operation declares. */
const NEVER_SELECTED = new Set(['ProjectToken.displayToken']);
/** Field names that suggest a secret: each match needs a recorded reason. */
const SENSITIVE_NAME = /token|secret|password|credential|private|api_?key/i;
const SENSITIVE_BUT_SAFE = new Map<string, string>([
  ['Query.projectToken', 'returns the scope of the token in the header, never a token'],
  [
    'CustomDomainStatus.verificationToken',
    'a value the domain owner publishes in a DNS TXT record to prove ownership',
  ],
]);

interface SelectedField {
  readonly coordinate: string;
  readonly namedType: string;
}

function selectedFields(document: string): SelectedField[] {
  const fields: SelectedField[] = [];
  const typeInfo = new TypeInfo(schema);
  visit(
    parse(document),
    visitWithTypeInfo(typeInfo, {
      Field() {
        const parent = typeInfo.getParentType();
        const definition = typeInfo.getFieldDef();
        if (parent != null && definition != null) {
          fields.push({
            coordinate: `${parent.name}.${definition.name}`,
            namedType: getNamedType(definition.type).name,
          });
        }
      },
    }),
  );
  return fields;
}

const all: Operation<unknown, unknown>[] = (Object.values(operations) as unknown[]).filter(
  isOperation,
);

describe('Railway operations', () => {
  it('are all found, with unique names', () => {
    expect(all.length).toBeGreaterThan(1);
    expect(new Set(all.map((operation) => operation.name)).size).toBe(all.length);
  });

  describe.each(all.map((operation) => [operation.name, operation] as const))('%s', (_, op) => {
    it('is one operation of its declared kind and name', () => {
      const definitions = parse(op.document).definitions;
      expect(definitions).toHaveLength(1);
      const definition = definitions[0] as OperationDefinitionNode;
      expect(definition.kind).toBe(Kind.OPERATION_DEFINITION);
      expect(definition.operation).toBe(op.kind);
      expect(definition.name?.value).toBe(op.name);
    });

    it("validates against Railway's schema", () => {
      expect(validate(schema, parse(op.document)).map((error) => error.message)).toEqual([]);
    });

    it('declares every opaque field it selects, and only those', () => {
      const opaque = selectedFields(op.document)
        .filter(
          (field) =>
            isScalarType(schema.getType(field.namedType)) && !PLAIN_SCALARS.has(field.namedType),
        )
        .map((field) => field.coordinate);
      expect([...new Set(opaque)].sort()).toEqual([...op.opaqueFields].sort());
    });

    it('declares whether it returns variable values', () => {
      const returnsValues = selectedFields(op.document).some((field) =>
        VARIABLE_VALUE_SCALARS.has(field.namedType),
      );
      expect(op.returnsVariableValues).toBe(returnsValues);
    });

    it('selects no secret-looking field without a recorded reason', () => {
      for (const field of selectedFields(op.document)) {
        expect(NEVER_SELECTED.has(field.coordinate), field.coordinate).toBe(false);
        const name = field.coordinate.split('.')[1] ?? '';
        if (SENSITIVE_NAME.test(name)) {
          expect(SENSITIVE_BUT_SAFE.has(field.coordinate), field.coordinate).toBe(true);
        }
      }
    });
  });
});

// The fake API answers with whole objects whatever a document selects, so a
// field the tools read but a document left out would pass every other test.
describe('log documents', () => {
  it.each([operations.DEPLOYMENT_LOGS, operations.ENVIRONMENT_LOGS])(
    '$name selects what get_logs shows: timestamp, message and attributes',
    (op) => {
      const selected = new Set(selectedFields(op.document).map((field) => field.coordinate));
      for (const coordinate of [
        'Log.timestamp',
        'Log.message',
        'Log.attributes',
        'LogAttribute.key',
        'LogAttribute.value',
      ]) {
        expect(selected.has(coordinate), coordinate).toBe(true);
      }
    },
  );
});
