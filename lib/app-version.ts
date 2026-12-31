import packageJson from "../package.json";
import { APP_COMMIT } from "./app-commit";

const commit = process.env.NEXT_PUBLIC_APP_COMMIT?.trim() || APP_COMMIT;

export function appBuildLabel() {
  return commit ? `v${packageJson.version} · ${commit}` : `v${packageJson.version}`;
}
