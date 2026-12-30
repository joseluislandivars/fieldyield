import packageJson from "../package.json";

const commit = process.env.NEXT_PUBLIC_APP_COMMIT?.trim() ?? "";

export function appBuildLabel() {
  return commit ? `v${packageJson.version} · ${commit}` : `v${packageJson.version}`;
}
