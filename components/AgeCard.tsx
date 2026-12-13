"use client";

import { Card, CardContent } from "@/components/ui/card";
import type { AgeStats } from "@/lib/age";

export function AgeCard({ stats }: { stats: AgeStats }) {
  // The counts are exactly what the repost chain did; 拍屏 only shows up when
  // it happened, so most presets keep the three-tile row.
  const tiles = [
    { value: stats.uploads, label: "次上传" },
    { value: stats.screenshots, label: "次截图" },
    ...(stats.screenPhotos > 0 ? [{ value: stats.screenPhotos, label: "次拍屏" }] : []),
    { value: stats.compressions, label: "次 JPEG 压缩" },
  ];
  return (
    <Card className="w-full">
      <CardContent className="flex flex-col items-center gap-4 py-6">
        <div className="text-center">
          <p className="text-xs tracking-widest text-neutral-400">互联网年龄</p>
          <p className="text-4xl font-semibold tabular-nums">{stats.years} 年</p>
        </div>
        <p className="text-xs text-neutral-400">这张图经历了</p>
        <div
          className={`grid w-full gap-2 text-center ${
            tiles.length === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"
          }`}
        >
          {tiles.map((t) => (
            <Stat key={t.label} value={t.value} label={t.label} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="rounded-lg bg-neutral-50 px-2 py-3">
      <p className="text-xl font-medium tabular-nums">{value}</p>
      <p className="text-xs text-neutral-400">{label}</p>
    </div>
  );
}
