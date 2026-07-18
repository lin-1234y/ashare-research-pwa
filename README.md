# A股研究

个人使用的真实数据 A 股研究 PWA。应用部署为静态 GitHub Pages，浏览器按需读取公开行情、财务和披露索引，并把自选股及研究结果保存在当前设备的独立 IndexedDB 中。

## 能力

- 按股票名称或六位代码搜索沪深京 A 股。
- 腾讯、东方财富、新浪行情自动降级，读取前复权日 K。
- 展示公开财务指标、公告、新闻和券商研报索引。
- 计算 MA5/10/20/60、MACD、RSI14、支撑压力、波动率和最大回撤。
- 根据普通公司、银行、券商、保险模板计算可展开的规则评分。
- 指标完整度不足 70% 时不输出综合分，不用默认值伪造结果。
- 首次联网研究后，可在 iPhone Home Screen 离线查看已缓存股票。

## 本地运行

不要直接双击 `index.html`。Service Worker 和部分真实数据请求需要 HTTP/HTTPS：

```powershell
python -m http.server 4173
```

打开 `http://localhost:4173/?symbol=000792.SZ`。

## 检查

```powershell
npm test
npm run check
```

## 数据与存储

- 行情和前复权日 K：腾讯、东方财富、新浪公开页面接口。
- 财务指标：东方财富公开财务数据。
- 公告：交易所披露索引及东方财富公告索引，重要事实应回到公告原文核对。
- 新闻和研报：只保存标题、日期、来源和原文链接，不复制正文。
- 本地数据库：`ashare-research-prod-v1`，不读取 `ashare-trading` 的任何存储。

免费网页接口可能变更、限流或延迟。请求失败时，应用保留上一次成功缓存并明确标注数据过期。

## 修改前备份

修改现有项目文件前运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\backup.ps1
```

备份保存在 `.backups\YYYYMMDD-HHmmss\`，该目录不会提交到 Git。

## GitHub Pages

仓库根目录可直接作为 Pages 发布源。发布后在 iPhone Safari 打开：

```text
https://<GitHub用户名>.github.io/ashare-research-pwa/
```

选择“分享”→“添加到主屏幕”。

## 声明

本工具用于整理公开研究材料和复现固定规则，不提供确定性买卖建议。数据可能存在延迟、遗漏或口径差异，重要决策前必须核对公司原始财报和交易所公告。
