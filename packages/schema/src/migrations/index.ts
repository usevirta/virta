export { CURRENT_SCHEMA_VERSION, MIGRATIONS, type Migration } from "./registry";
export { canOpen, getSchemaVersion, migrateDoc, UnsupportedSchemaVersionError } from "./run";
export { followLegacyZOrder } from "./v4";
export { followLegacyNodeText } from "./v5";
export { followLegacyComponentItems } from "./v6";
export { followLegacyPageMeta } from "./v7";
