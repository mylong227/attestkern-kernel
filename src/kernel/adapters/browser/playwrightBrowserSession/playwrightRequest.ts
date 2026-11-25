
export interface PlaywrightRequest {
  method(): string;
  url(): string;
  failure(): { errorText?: string } | null;
}
