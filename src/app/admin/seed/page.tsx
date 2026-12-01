"use client"

import { useState } from "react"
import { useI18n } from "@/contexts/i18n-context"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { apiFetch } from "@/lib/client-api"
import { toast } from "sonner"
import { CheckCircle, Database, Sparkle } from "@phosphor-icons/react";

export default function AdminSeedPage() {
  const { t } = useI18n()
  const [seeding, setSeeding] = useState(false)
  const [result, setResult] = useState<{ categories: number; products: number } | null>(null)

  const handleSeed = async () => {
    setSeeding(true)
    setResult(null)
    try {
      const res = await apiFetch("/api/admin/seed", { method: "POST" })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || "生成失败")
      setResult(json.data)
      toast.success("演示数据已生成")
    } catch (err) {
      toast.error(err instanceof Error ? (err as Error).message : "生成失败")
    } finally { setSeeding(false) }
  }

  return (
    <div className="flex"><div className="flex-1 p-8">
        <div className="mb-8">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Database className="h-6 w-6" /> {t("seed.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("seed.desc")}</p>
        </div>

        <div className="grid gap-6 max-w-xl">
          {/* 生成 */}
          <Card className="border-blue-200">
            <CardHeader>
              <div className="flex items-center gap-2">
                <Sparkle className="h-5 w-5 text-blue-600" />
                <CardTitle>生成演示数据</CardTitle>
              </div>
              <CardDescription>
                自动创建 6 个分类、15 个商品、库存记录
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="text-sm space-y-2">
                <li className="flex items-center gap-2">✅ 商业咨询 / 技术顾问 / 语言培训（咨询服务）</li>
                <li className="flex items-center gap-2">✅ 数字模板 / 在线课程 / 电子书籍（虚拟商品）</li>
                <li className="flex items-center gap-2">✅ 多语言标题（中/英/葡）</li>
                <li className="flex items-center gap-2">✅ 库存记录（虚拟商品 999 / 服务 50）</li>
              </ul>
              <Button onClick={handleSeed} disabled={seeding} className="w-full bg-blue-600 text-white hover:bg-blue-700 transition-colors">
                {seeding ? t("seed.generating") : t("seed.btn_generate")}
              </Button>
              {result && (
                <p className="text-sm text-green-600 flex items-center gap-1">
                  <CheckCircle className="h-4 w-4" />
                  已生成 {result.categories} 个分类、{result.products} 个商品
                </p>
              )}
            </CardContent>
          </Card>

        </div>
      </div>
    </div>
  )
}
