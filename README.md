# web2appstore-shots

Tab-style language switch:
[`TR Turkce`](#tr-turkce) | [`EN English`](#en-english)

<details open>
<summary id="tr-turkce"><strong>TR Turkce</strong></summary>

## Nedir

Herhangi bir web URL'sinden App Store screenshot seti ureten CLI aracidir.
Platform bagimsizdir ve herhangi bir modern web uygulamasinda calisir.

## Hizli Baslangic (30 sn)

1. Kurulum:

```bash
npm install
npm run install:browsers
```

PowerShell:

```powershell
npm.cmd install
npm.cmd run install:browsers
```

2. Calistir (`auto` + varsayilan `#export`):

```bash
node exporter.mjs --url https://example.com --count 6 --out out
```

3. Cikti:

- `out/full.png`
- `out/iphone_6_5_1290x2796/01.png ... 06.png`
- `out/iphone_6_9_1320x2868/01.png ... 06.png`
- `out/iphone17_6_3_1206x2622/01.png ... 06.png`

## Modlar

- `auto` (onerilen):
- Varsayilan selector `#export`.
- Her eslesen elemani tek tek screenshot alir (tekrar eden dilim sorununu engeller).
- `grid`:
- Tam sayfayi dikey dilimlere boler.
- `gap` ile dilimler arasi bosluk ekleyebilirsin.

## Hangi sayfalarda calisir

Evet.

- URL `http/https` oldugu surece calisir.
- Yapili kartlar icin selector ver (`--selector`).
- Sayfa yapisi belirsizse `grid` fallback kullan.

## Parametreler

- `--url` zorunlu
- `--count` varsayilan `6`
- `--out` varsayilan `./out`
- `--mode` `auto` veya `grid`
- `--selector` (auto icin, varsayilan `#export`)
- `--gap` (grid icin, varsayilan `0`)

## SIk Hatalar

- `Missing value for --out`: `--out out` seklinde deger ver.
- `Selector matched zero elements`: selector yanlis, sayfada test et.
- `Selector matched X elements but COUNT=Y`: selector veya count'i duzelt.
- `spawn EPERM`: ortam/policy izni kisitli.

</details>

<details>
<summary id="en-english"><strong>EN English</strong></summary>

## What It Is

CLI tool that exports App Store screenshot sets from any web URL.
It is platform-agnostic and works with any modern web app.

## Quick Start (30 sec)

1. Install:

```bash
npm install
npm run install:browsers
```

PowerShell:

```powershell
npm.cmd install
npm.cmd run install:browsers
```

2. Run (`auto` + default `#export`):

```bash
node exporter.mjs --url https://example.com --count 6 --out out
```

3. Output:

- `out/full.png`
- `out/iphone_6_5_1290x2796/01.png ... 06.png`
- `out/iphone_6_9_1320x2868/01.png ... 06.png`
- `out/iphone17_6_3_1206x2622/01.png ... 06.png`

## Modes

- `auto` (recommended):
- Default selector is `#export`.
- Captures each matched element as its own screenshot (prevents repeated slices).
- `grid`:
- Splits the full page into vertical slices.
- `gap` adds spacing between slices.

## What Pages Does It Support

Yes.

- Works with any `http/https` page.
- Use `--selector` when your target blocks are structured.
- Use `grid` as a fallback when layout is unknown.

## Parameters

- `--url` required
- `--count` default `6`
- `--out` default `./out`
- `--mode` `auto` or `grid`
- `--selector` (for auto, default `#export`)
- `--gap` (for grid, default `0`)

## Common Errors

- `Missing value for --out`: pass a value like `--out out`.
- `Selector matched zero elements`: selector is wrong, verify in DevTools.
- `Selector matched X elements but COUNT=Y`: adjust selector or count.
- `spawn EPERM`: environment/policy permission issue.

</details>
