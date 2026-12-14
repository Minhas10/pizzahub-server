import { encodeDeterministicId } from "./adapter/get-id-field.mjs";
import { getDatabaseFieldIndexName, getDatabaseIndexName, getDatabaseIndexStringLength, getPortableDatabaseIdentifierKey, resolveDatabaseSchemaIndexes, resolveDatabaseTableIndexes } from "./database-index.mjs";
import { isUniqueViolation } from "./errors.mjs";
import { getAuthTablesWithResolvedIndexes } from "./get-tables.mjs";
import { checksSchema, createSchemaCheck, invalidateSchemaChecks, registerSchemaCheck, runtimeSchemaCheckFor, schemaCheckFor } from "./schema-check.mjs";
import { SchemaMismatchError, diffSchema, formatSchemaFinding, getExpectedSchema } from "./schema-diff.mjs";
import { redactSecondaryStorageErrors } from "./secondary-storage-errors.mjs";
export { SchemaMismatchError, checksSchema, createSchemaCheck, diffSchema, encodeDeterministicId, formatSchemaFinding, getAuthTablesWithResolvedIndexes, getDatabaseFieldIndexName, getDatabaseIndexName, getDatabaseIndexStringLength, getExpectedSchema, getPortableDatabaseIdentifierKey, invalidateSchemaChecks, isUniqueViolation, redactSecondaryStorageErrors, registerSchemaCheck, resolveDatabaseSchemaIndexes, resolveDatabaseTableIndexes, runtimeSchemaCheckFor, schemaCheckFor };
