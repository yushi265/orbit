import { z } from "zod";

export const AGENT_NAME_HEADER = "X-Orbit-Agent";

// 大文字を小文字へ直して受けると送る側の表記揺れが直らないため、正規化せず形式違反として拒否する。
export const agentNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
