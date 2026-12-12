export type CompileRequest = {
  revision: number;
  config: string;
  includeUtilities?: boolean;
  sources: string[];
};
export type CompileResult = {
  revision: number;
  css?: string;
  utilities?: string[];
  warnings: string[];
  error?: string;
};
