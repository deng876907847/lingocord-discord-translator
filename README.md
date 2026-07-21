# LingoCord

面向 Discord 网页版的 Chrome Manifest V3 实时翻译扩展。它保留原消息，并在消息下方追加译文；Discord 动态加载新消息或切换频道后会自动继续翻译。

## 功能

- 消息原文与译文实时对照，支持全宽和紧凑布局
- 翻译频道、私信及 Discord 导航标签
- Google、MyMemory、LibreTranslate、DeepL 四种引擎切换
- 自动检测源语言，支持常用目标语言
- 自定义字体、字号、行高、文字颜色和背景颜色
- 柔和、玻璃、极简、强调四种译文背景
- 请求去重、四并发限流及 500 条内存缓存
- DeepL 和 LibreTranslate 密钥仅保存在本机 `chrome.storage.local`

## 安装

1. 在 Chrome 打开 `chrome://extensions`。
2. 打开右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择本项目目录 `discord翻译`。
5. 打开或刷新 `https://discord.com/app`，点击工具栏中的 LingoCord 设置翻译方式。

修改扩展代码后，需要在扩展管理页点击“重新加载”，再刷新 Discord 页面。

## 翻译引擎

| 引擎 | 默认可用 | 说明 |
| --- | --- | --- |
| Google | 是 | 使用公开网页翻译端点，无可用性 SLA，适合直接试用 |
| MyMemory | 是 | 公共接口有每日额度限制 |
| LibreTranslate | 视服务而定 | 默认公共服务可能要求 API 密钥 |
| DeepL | 否 | 需要 DeepL API Free 密钥 |

网络请求只包含需要翻译的 Discord 文本、源语言和目标语言，并发送至用户选择的翻译服务。扩展不会读取或发送 Discord 登录令牌，也不会翻译输入框中尚未发送的内容。

## 开发检查

项目没有运行时依赖：

```powershell
npm run check
npm test
```

浏览器界面可直接打开 `dev/preview.html` 进行预览，不会发起真实翻译请求。

## 开源许可

本项目采用 [MIT License](LICENSE)，允许自由使用、修改、分发和商业使用，但需保留许可证和版权声明。
