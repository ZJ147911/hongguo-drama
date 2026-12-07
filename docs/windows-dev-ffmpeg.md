# Windows 开发版下载验证

2026-12-07，开发版任务从 `openhongguo` 收到视频数据后，在 FFmpeg 处理阶段失败。项目的 `build/ffmpeg` 和 Windows PATH 均缺少 FFmpeg 与 FFprobe。

运行 `node scripts/setup-ffmpeg.js`，校验 FFmpeg 7.1 Essentials 压缩包的 SHA-256，通过 Windows 自带的 `tar.exe` 解压到项目构建目录。两个工具的版本命令以及 `node scripts/check-ffmpeg-resolution.cjs` 均通过。

从报同一错误的红果任务中随机抽到《太玄胎珠传第十六季》第 121 集。使用独立开发版资料和下载目录，以静音参数启动 Electron，通过应用的真实下载队列重新下载。任务状态为已完成。FFprobe 读取到 1920×1080 HEVC 视频、AAC 音轨、59.88 秒时长和 8,116,439 字节文件。本次只验证单集下载和成品探测，未做播放或发行包验收。
