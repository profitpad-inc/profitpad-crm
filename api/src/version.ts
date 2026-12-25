// The release this API runs. The image sets PCRM_RELEASE (api/Dockerfile);
// images from before v0.3.57 only had PCRM_VERSION, which .env overrides with
// the release to follow ("latest").
export const RELEASE: string | null = process.env.PCRM_RELEASE || process.env.PCRM_VERSION || null;
