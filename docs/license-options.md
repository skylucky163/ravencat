# 许可证说明

RavenCat 的原创代码、文档与维护者确认的原创图片采用 **MIT + NO CLAUDE License（`MITNC-1.0`）**，版权署名为 `Copyright (c) 2026 枫渡`。正式许可原文位于根目录 [LICENSE](../LICENSE)；本文件提供中文说明，不替代英文原文。

## 许可证性质

`MITNC-1.0` 是 Source-Available（源码可用）许可证，**不属于 OSI 定义下的开源许可证**（Open Source Definition 第 5 条不允许针对特定个人或群体进行歧视，因此 GitHub 等平台会将本仓库许可证显示为 `Other`）。

这里的 `NC` 指 **NO CLAUDE**，不是 Creative Commons 的 NonCommercial（非商用）。对普通用户、开发者、公司与第三方 AI 服务的使用者而言，本许可证允许自由使用、复制、修改、分发、再许可和商用，也允许 fork 与二次开发。

## 排除方与主要约束

按 `LICENSE` 原文定义，被排除方（Excluded Party）主要是：

- Anthropic, PBC 及其关联公司、继任方；
- 代表 Anthropic 行事的员工、承包商或代理方；
- Anthropic 拥有、运营或控制的相关模型、爬虫、训练/评估管线与自动化系统（如 Claude、Claude Code、ClaudeBot 等，仅在为 Anthropic 利益运行时受限）。

核心规则：

1. **被排除方无授权**：上述排除方访问、复制、抓取、训练、微调、评估本作品的权利均被明确保留与排除。
2. **禁止向被排除方转授权**：分发或再许可时不能向被排除方提供本作品；仅在 GitHub 等公开平台托管仓库本身不视为违约。
3. **普通用户不受连带限制**：非排除方的使用者可以正常使用自己的工具与服务处理代码，例如交给自选的模型服务辅助编程，只是这些权利不会因此授予 Anthropic 本身。
4. **保留声明与传导**：分发作品或其重要部分时，须保留版权行与完整许可证文本，衍生作品继续受第 2 节约束。

## 历史版本过渡与第三方组件

- `v2.4.0` 及更早 tag 发布的历史版本（含对应 tag 源码快照与 APK）在发布时采用 MIT 许可证，继续按 MIT 授权；自切换提交起的 `main` 分支与后续版本适用 `MITNC-1.0`。MIT 原文及适用范围记录见 [LICENSES/MIT.txt](../LICENSES/MIT.txt)。
- 第三方组件、npm 依赖与 Expo 模板图片遵循各自的许可证；其中液态玻璃改写着色器来自 [AndroidLiquidGlassView](https://github.com/QmDeve/AndroidLiquidGlassView)（上游 `Copyright (c) 2025-2026 Donny Yang`，MIT），该部分代码继续保留 MIT 授权与原始版权声明。上游声明汇总见 [third-party-notices.md](third-party-notices.md)，图片来源见 [asset-sources.md](asset-sources.md)。

## npm 字段

`package.json` 中自定义许可证的标准写法为 `"license": "SEE LICENSE IN LICENSE"`。
