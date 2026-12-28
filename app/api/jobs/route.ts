import { NextRequest, NextResponse } from "next/server";
import { authorized } from "@/src/web/auth";
import { errorResponse, readForm } from "@/src/web/http";
import { createJob, getMaxRequestBytes, listJobs } from "@/src/web/jobs";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ jobs: listJobs() });
}

export async function POST(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const job = await createJob(await readForm(request, getMaxRequestBytes()));
    return NextResponse.json({ job }, { status: 202 });
  } catch (error) {
    return errorResponse(error, "Unable to start the audiobook render.");
  }
}
