// @title 向量点积与余弦相似度交互实验
import React, { useState } from 'react'
import { Compass, RotateCcw, Sparkles } from 'lucide-react'

interface Vec2 {
  x: number
  y: number
}

export default function VectorSimilarityLab() {
  const [angleA, setAngleA] = useState<number>(() => {
    const saved = localStorage.getItem('mica_vec_a')
    return saved ? Number(saved) : 25
  })
  const [angleB, setAngleB] = useState<number>(() => {
    const saved = localStorage.getItem('mica_vec_b')
    return saved ? Number(saved) : 70
  })

  const radA = (angleA * Math.PI) / 180
  const radB = (angleB * Math.PI) / 180
  const vecA: Vec2 = { x: Math.cos(radA), y: Math.sin(radA) }
  const vecB: Vec2 = { x: Math.cos(radB), y: Math.sin(radB) }

  const dotProduct = vecA.x * vecB.x + vecA.y * vecB.y
  const diffDeg = Math.abs(angleA - angleB)
  const normalizedAngle = diffDeg > 180 ? 360 - diffDeg : diffDeg

  const updateA = (val: number) => {
    setAngleA(val)
    localStorage.setItem('mica_vec_a', String(val))
  }

  const updateB = (val: number) => {
    setAngleB(val)
    localStorage.setItem('mica_vec_b', String(val))
  }

  const cx = 140
  const cy = 140
  const r = 105

  return (
    <div className="min-h-screen bg-zinc-950 p-6 text-zinc-100">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="flex items-start justify-between border-b border-zinc-800 pb-4">
          <div>
            <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-indigo-500/15 px-2.5 py-0.5 text-xs text-indigo-300">
              <Sparkles className="h-3.5 w-3.5" />
              <span>React TSX 离线沙箱示例</span>
            </div>
            <h1 className="text-2xl font-bold text-amber-300">
              向量点积与余弦相似度交互实验
            </h1>
            <p className="mt-1 text-sm text-zinc-400">
              调节单位向量 A 与 B 的角度，实时观察夹角 θ、点积（Dot Product）与余弦相似度的变化。
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              updateA(25)
              updateB(70)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重置
          </button>
        </header>

        <div className="grid gap-6 md:grid-cols-2">
          <div className="flex flex-col items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-zinc-200">
              <Compass className="h-4 w-4 text-amber-400" />
              二维单位圆投影
            </h2>
            <svg width="280" height="280" className="overflow-visible">
              <circle cx={cx} cy={cy} r={r} fill="none" stroke="#27272a" strokeWidth="1.5" />
              <line x1={cx - r - 10} y1={cy} x2={cx + r + 10} y2={cy} stroke="#3f3f46" strokeDasharray="4 4" />
              <line x1={cx} y1={cy - r - 10} x2={cx} y2={cy + r + 10} stroke="#3f3f46" strokeDasharray="4 4" />

              {/* Vector A */}
              <line
                x1={cx}
                y1={cy}
                x2={cx + vecA.x * r}
                y2={cy - vecA.y * r}
                stroke="#f59e0b"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle cx={cx + vecA.x * r} cy={cy - vecA.y * r} r="5" fill="#f59e0b" />

              {/* Vector B */}
              <line
                x1={cx}
                y1={cy}
                x2={cx + vecB.x * r}
                y2={cy - vecB.y * r}
                stroke="#38bdf8"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle cx={cx + vecB.x * r} cy={cy - vecB.y * r} r="5" fill="#38bdf8" />
            </svg>
          </div>

          <div className="flex flex-col justify-between space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/70 p-5">
            <div>
              <h2 className="mb-3 text-sm font-semibold text-zinc-200">角度调节</h2>
              <label className="block space-y-1 text-xs text-amber-300">
                <span>向量 A 角度：{angleA}°</span>
                <input
                  type="range"
                  min={0}
                  max={360}
                  value={angleA}
                  onChange={(e) => updateA(Number(e.target.value))}
                  className="w-full accent-amber-400"
                />
              </label>

              <label className="mt-4 block space-y-1 text-xs text-sky-300">
                <span>向量 B 角度：{angleB}°</span>
                <input
                  type="range"
                  min={0}
                  max={360}
                  value={angleB}
                  onChange={(e) => updateB(Number(e.target.value))}
                  className="w-full accent-sky-400"
                />
              </label>
            </div>

            <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-400">夹角 θ</span>
                <span className="font-mono font-semibold text-zinc-100">
                  {normalizedAngle.toFixed(1)}°
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">cos(θ) 余弦相似度</span>
                <span className="font-mono font-semibold text-emerald-400">
                  {dotProduct.toFixed(4)}
                </span>
              </div>
              <div className="pt-1 text-[11px] text-zinc-500">
                当 θ = 0° 时相似度为 +1.0（完全同向）；当 θ = 90° 时正交为 0；当 θ = 180° 时完全反向为 -1.0。
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
