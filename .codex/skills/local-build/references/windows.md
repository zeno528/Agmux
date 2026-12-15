## Windows

### 图片预检（NSIS 用）

如果 `src-tauri/icons/installer-header.bmp` 或 `installer-sidebar.bmp` 存在，先确认它们是 NSIS 可读的经典 BMP：`BITMAPINFOHEADER`（DIB 大小 40）、24-bit、`BI_RGB` 无压缩。不要把 ImageMagick 默认生成的 BMP V4/V5 直接交给 NSIS：

```powershell
foreach ($bmp in @('src-tauri/icons/installer-header.bmp', 'src-tauri/icons/installer-sidebar.bmp')) {
  if (-not (Test-Path -LiteralPath $bmp)) { continue }
  $bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $bmp))
  if ($bytes.Length -lt 54) { throw "Truncated BMP: $bmp" }
  $dib = [BitConverter]::ToUInt32($bytes, 14)
  $bpp = [BitConverter]::ToUInt16($bytes, 28)
  $compression = [BitConverter]::ToUInt32($bytes, 30)
  if ($bytes[0] -ne 0x42 -or $bytes[1] -ne 0x4d -or $dib -ne 40 -or $bpp -ne 24 -or $compression -ne 0) {
    throw "NSIS installer image is not classic 24-bit BI_RGB BMP: $bmp"
  }
}
```

NSIS 3.11 Modern UI 的官方推荐尺寸是 header `150×57`、welcome/finish sidebar `164×314`。这些是 96-DPI 下的逻辑控件尺寸，不是高 DPI 的 2x 资源规格；Agmux 为 163-DPI/高 DPI 场景交付 `300×114`、`328×628` 的矢量重采样 BMP，保持相同宽高比。默认 `MUI_*_BITMAP_STRETCH` 为 `FitControl`，高 DPI 或 CJK 字体会让控件变大并触发运行时放大。用户反馈发糊时，先区分"源图低分辨率"和"安装器运行时缩放"，不要仅靠换 BMP 编码判断画质。

默认构建 NSIS exe 和 MSI。用户仅需 NSIS 安装包时使用注释中的命令。

```powershell
$buildLog = Join-Path $env:TEMP "agmux-tauri-build-$PID.log"
pnpm tauri build 2>&1 | Tee-Object -FilePath $buildLog   # 快速模式改为: pnpm tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (Select-String -LiteralPath $buildLog -Pattern 'Unsupported format|warning 5040' -Quiet) {
  throw "NSIS rejected an installer image; inspect $buildLog and fix the BMP format before distributing the package."
}
```

即便进程返回成功，NSIS 报 `Unsupported format` 或 `warning 5040` 仍视为失败。核对本次输出的 `bundle/nsis/*.exe` 和默认构建的 `bundle/msi/*.msi`，排除旧产物。

- 本次改动含 `src-tauri/icons` 时默认直接增量构建，不得自动运行 `cargo clean` 或删除旧产物；如 EXE 仍嵌入旧图标，先保留/备份现有安装包，再向用户说明并获确认后做定向清理
- 图标回归检查：按尺寸查找 `icon.ico` 中的 32 px、48 px 和 256 px 图层，核对它们与 `src-tauri/icons/icon.svg` 的轮廓及透明留白一致；画布的像素尺寸和底板的可见尺寸都要核对。
- 画质排查依据：[NSIS Modern UI 2 文档](https://nsis.sourceforge.io/Docs/Modern%20UI%202/Readme.html)；如需改变高 DPI 缩放行为，必须用 Tauri 的自定义 NSIS 模板，不要把未验证的 `NoStretch` 选项直接写进生成脚本
