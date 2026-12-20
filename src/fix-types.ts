/** One SonarQube Cloud issue, trimmed to what the Clerk and Tirion need. */
export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity: string;
  readonly message: string;
  /** Path relative to the repository root. */
  readonly file: string;
  readonly line?: number;
}
