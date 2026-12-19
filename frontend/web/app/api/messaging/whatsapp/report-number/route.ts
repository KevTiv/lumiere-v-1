import { readMeta } from "@/lib/meta-whatsapp-server"

export const runtime = "nodejs"

export const GET = (request: Request) => readMeta(request, "report-number")
