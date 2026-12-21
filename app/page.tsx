"use client";

import dynamic from "next/dynamic";

const FieldApp = dynamic(() => import("@/components/field-app").then((mod) => mod.FieldApp), { ssr: false });

export default function Page() {
  return <FieldApp />;
}
