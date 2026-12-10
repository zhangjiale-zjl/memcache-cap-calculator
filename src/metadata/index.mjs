// The first registered baseline is the default for the page and the probe CLI.
export const versions = [
  (await import("./versions/latest/profile.mjs")).default,
  (await import("./versions/1.3.1/profile.mjs")).default,
];
export const defaultVersionId = versions[0].id;
