/**
 * 试播（SPEC §21.4）：直接播 CSP 的 .clip，像 CSP / Photoshop 的时间轴预览，不导出 mp4。
 *   - 打开时先读结构（很快），然后按需把每张赛璐璐画成小图（长边 ≤ 1280），画好的帧存起来，第二遍就流畅了。
 *   - 空格 = 播放 / 暂停，← → = 上一帧 / 下一帧，可以拖进度条，可以循环。
 *   - 只是预览：混合模式除了「普通」都按普通画，图层蒙版、滤镜、摄像机移动不算（右下角写着）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n/I18n";
import { blobSource } from "@/lib/audit/bytes";
import { decodeTiles, frameCels, readClipAnimation, type ClipAnimation, type ClipLayer } from "@/lib/audit/clipAnim";

const MAX_SIDE = 1280;

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** 把一个 .clip 的每一帧画出来（按需、带缓存）。 */
export class ClipRenderer {
  readonly scale: number;
  readonly w: number;
  readonly h: number;
  private layers = new Map<number, Promise<HTMLCanvasElement | null>>();
  private frames = new Map<string, Promise<HTMLCanvasElement>>();

  constructor(readonly anim: ClipAnimation) {
    this.scale = Math.min(1, MAX_SIDE / Math.max(anim.width, anim.height));
    this.w = Math.round(anim.width * this.scale);
    this.h = Math.round(anim.height * this.scale);
  }

  private layerCanvas(l: ClipLayer): Promise<HTMLCanvasElement | null> {
    let p = this.layers.get(l.id);
    if (!p) {
      p = (async () => {
        if (!l.pixels) return null;
        const block = await this.anim.ext(l.pixels);
        if (!block) return null;
        const set = await decodeTiles(block, this.anim.width, this.anim.height);
        if (!set.tiles.size) return null;
        const out = makeCanvas(this.w, this.h);
        const ctx = out.getContext("2d")!;
        ctx.imageSmoothingQuality = "high";
        const tile = makeCanvas(256, 256);
        const tctx = tile.getContext("2d")!;
        const step = 256 * this.scale;
        for (const [i, rgba] of set.tiles) {
          tctx.putImageData(new ImageData(rgba as unknown as Uint8ClampedArray<ArrayBuffer>, 256, 256), 0, 0);
          const col = i % set.cols;
          const row = Math.floor(i / set.cols);
          // 多画半个像素，免得缩小以后格子之间露缝
          ctx.drawImage(tile, col * step, row * step, step + 0.5, step + 0.5);
        }
        return out;
      })();
      this.layers.set(l.id, p);
    }
    return p;
  }

  private async draw(ctx: CanvasRenderingContext2D, l: ClipLayer, cels: Map<number, string | null>): Promise<void> {
    if (!l.visible || l.opacity <= 0) return;
    if (l.paper) {
      ctx.save();
      ctx.globalAlpha *= l.opacity;
      ctx.fillStyle = `rgb(${l.paper.join(",")})`;
      ctx.fillRect(0, 0, this.w, this.h);
      ctx.restore();
      return;
    }
    if (l.folder) {
      let kids = l.children;
      if (l.animation) {
        const want = cels.get(l.id);
        kids = want == null ? [] : l.children.filter((c) => c.name === want).slice(0, 1).map((c) => ({ ...c, visible: true }));
      }
      if (!kids.length) return;
      // 文件夹：先画到一张单独的图上，再按文件夹的不透明度叠上去
      const sub = makeCanvas(this.w, this.h);
      const sctx = sub.getContext("2d")!;
      for (const c of kids) await this.draw(sctx, c, cels);
      ctx.save();
      ctx.globalAlpha *= l.opacity;
      ctx.drawImage(sub, 0, 0);
      ctx.restore();
      return;
    }
    const img = await this.layerCanvas(l);
    if (!img) return;
    ctx.save();
    ctx.globalAlpha *= l.opacity;
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  /** 第 frame 帧（从 0 数）。同样的张号组合只画一次。 */
  frame(frame: number): Promise<HTMLCanvasElement> {
    const cels = frameCels(this.anim, frame);
    const key = Array.from(cels.entries())
      .map(([id, c]) => `${id}:${c ?? "-"}`)
      .join("|");
    let p = this.frames.get(key);
    if (!p) {
      p = (async () => {
        const out = makeCanvas(this.w, this.h);
        const ctx = out.getContext("2d")!;
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, this.w, this.h);
        for (const c of this.anim.root.children) await this.draw(ctx, c, cels);
        return out;
      })();
      this.frames.set(key, p);
    }
    return p;
  }
}

type Phase = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; renderer: ClipRenderer };

export function ClipPlayer({ getBlob }: { getBlob: () => Promise<Blob | null> }) {
  const { L, f } = useI18n();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [prepared, setPrepared] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef(0);
  frameRef.current = frame;

  useEffect(() => {
    let alive = true;
    (async () => {
      const blob = await getBlob();
      const anim = blob ? await readClipAnimation(blobSource(blob)) : null;
      if (!alive) return;
      if (!anim) return setPhase({ kind: "failed" });
      const renderer = new ClipRenderer(anim);
      setPhase({ kind: "ready", renderer });
      // 后台把每一帧先画好（一帧一帧来，不卡界面）
      for (let i = 0; i < anim.frameCount && alive; i++) {
        await renderer.frame(i);
        if (alive && (i % 4 === 3 || i === anim.frameCount - 1)) setPrepared(i + 1);
        await new Promise((r) => setTimeout(r, 0));
      }
    })().catch(() => alive && setPhase({ kind: "failed" }));
    return () => {
      alive = false;
    };
  }, [getBlob]);

  const renderer = phase.kind === "ready" ? phase.renderer : null;
  const total = renderer?.anim.frameCount ?? 0;
  const fps = renderer?.anim.fps ?? 24;

  // 把当前帧画到屏幕上
  useEffect(() => {
    if (!renderer) return;
    let alive = true;
    renderer.frame(frame).then((img) => {
      const c = canvasRef.current;
      if (!alive || !c) return;
      c.width = renderer.w;
      c.height = renderer.h;
      c.getContext("2d")!.drawImage(img, 0, 0);
    });
    return () => {
      alive = false;
    };
  }, [renderer, frame]);

  // 播放：按帧率走；下一帧还没画好就等它
  useEffect(() => {
    if (!renderer || !playing) return;
    let alive = true;
    let last = performance.now();
    let raf = 0;
    const tick = async (now: number) => {
      if (!alive) return;
      if (now - last >= 1000 / fps) {
        last = now;
        const next = frameRef.current + 1;
        if (next >= total) {
          if (!loop) {
            setPlaying(false);
            return;
          }
          await renderer.frame(0);
          setFrame(0);
        } else {
          await renderer.frame(next);
          setFrame(next);
        }
      }
      raf = requestAnimationFrame((t) => void tick(t));
    };
    raf = requestAnimationFrame((t) => void tick(t));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
    };
  }, [renderer, playing, loop, fps, total]);

  const step = useCallback((d: number) => {
    setPlaying(false);
    setFrame((x) => Math.max(0, Math.min(total - 1, x + d)));
  }, [total]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, textarea")) return;
      if (e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        setPlaying((p) => !p);
      } else if (e.key === "," || e.key === "ArrowLeft") {
        e.stopPropagation();
        step(-1);
      } else if (e.key === "." || e.key === "ArrowRight") {
        e.stopPropagation();
        step(1);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step]);

  if (phase.kind === "loading") return <div className="clip-player-msg muted">{L.viewer.clipLoading}</div>;
  if (phase.kind === "failed") return <div className="clip-player-msg muted">{L.viewer.clipFailed}</div>;
  const anim = phase.renderer.anim;
  const seconds = (frame / fps).toFixed(2);
  return (
    <div className="clip-player" data-testid="clip-player">
      <div className="clip-player-stage">
        <canvas ref={canvasRef} className="clip-player-canvas" />
      </div>
      <div className="clip-player-bar">
        <Button Label={playing ? L.viewer.clipPause : L.viewer.clipPlay} Style="Accent" Size="Small" onClick={() => setPlaying((p) => !p)} data-testid="clip-play" />
        <Button Label="◀" Style="Ghost" Size="Small" onClick={() => step(-1)} aria-label={L.viewer.clipPrev} />
        <Button Label="▶" Style="Ghost" Size="Small" onClick={() => step(1)} aria-label={L.viewer.clipNext} />
        <input
          type="range"
          className="clip-player-range"
          min={0}
          max={Math.max(0, total - 1)}
          value={frame}
          onChange={(e) => {
            setPlaying(false);
            setFrame(Number(e.target.value));
          }}
          aria-label={L.viewer.clipFrame}
        />
        <span className="label clip-player-count" data-testid="clip-frame">
          {f(L.viewer.clipCount, { n: frame + 1, total, s: seconds })}
        </span>
        <label className="label clip-player-loop">
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} /> {L.viewer.clipLoop}
        </label>
      </div>
      <p className="label clip-player-note">
        {f(L.viewer.clipFacts, { w: anim.width, h: anim.height, fps, n: anim.tracks.size })}
        {prepared < total ? ` · ${f(L.viewer.clipPreparing, { n: prepared, total })}` : ""} · {L.viewer.clipNote}
      </p>
    </div>
  );
}
