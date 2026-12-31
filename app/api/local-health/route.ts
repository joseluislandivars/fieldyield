import packageJson from "@/package.json";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { ok: true, app: "FieldYield", version: packageJson.version },
    { headers: { "Cache-Control": "no-store" } },
  );
}
