/**
 * The WHATWG URL class, available in browsers and in Node. Declared here instead of pulling in
 * the DOM or Node type libraries, so the package cannot use other environment-specific globals.
 */
declare class URL {
  constructor(url: string, base?: string);
  readonly hash: string;
  readonly hostname: string;
  readonly origin: string;
  readonly password: string;
  readonly pathname: string;
  readonly port: string;
  readonly protocol: string;
  readonly search: string;
  readonly username: string;
}
