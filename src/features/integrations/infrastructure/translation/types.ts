export interface TencentCloudTmtCredentials {
  secretId: string;
  secretKey: string;
}

export interface TencentCloudTmtOptions {
  region?: string;
  endpoint?: string;
  source?: string;
  target?: string;
  projectId?: number;
}
