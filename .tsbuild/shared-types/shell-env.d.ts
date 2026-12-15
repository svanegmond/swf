/** Valid host env name for `SWF_PROJECT_ENV_ALLOW` entries. */
export declare const SHELL_ENV_NAME_PATTERN = "^[A-Za-z_][A-Za-z0-9_]*$";
export declare const PROJECT_ENV_ALLOW_VAR = "SWF_PROJECT_ENV_ALLOW";
export declare function projectShellInherits(name: string, passThrough: readonly string[]): boolean;
