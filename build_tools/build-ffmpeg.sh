#!/usr/bin/env bash
# 编译精简版 FFmpeg / FFprobe 并安装到 bin/（各约 2.7~2.9 MB）。
# 注意：必须静态链接 winpthreads（-static），否则 ffmpeg.exe 依赖 libwinpthread-1.dll，
# 在没装 MinGW/Git Bash 的电脑上会直接启动失败（yt-dlp 无法合并音视频，留下分离的音轨/视频轨）。
#
# 精简策略：本软件只让 yt-dlp 做「音视频流合并 / 转封装（-c copy）」和流探测，
# 不做转码，因此只编译以下组件：
#   - 协议：file、pipe
#   - 解封装：mov、matroska、mpegts、flv、aac、mp3、flac、wav、ogg
#   - 封装：mp4、mov、ipod、matroska、webm、mp3、adts、flac、ogg、wav
#   - 解析器：aac/h264/hevc/mpeg4video/av1/vp9/vp8/opus/vorbis/flac/mpegaudio
#   - 比特流滤镜：aac_adtstoasc、mp4toannexb、vp9/av1/opus metadata 等
#   - 解码器：仅 vp9、av1（webm→mp4 时需要它们探测像素格式，否则 mp4 封装报错）
#
# 依赖：
#   - MinGW-w64 gcc（例如 WinLibs x86_64 posix-seh ucrt 压缩包），把其 bin 目录加入 PATH
#   - FFmpeg 7.1 源码：https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz
# 用法：bash build_tools/build-ffmpeg.sh /path/to/ffmpeg-7.1
set -euo pipefail

SRC="${1:?用法: bash build_tools/build-ffmpeg.sh <ffmpeg 源码目录>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SRC"

./configure \
  --prefix="$ROOT/build/ffmpeg-min" \
  --disable-everything --disable-autodetect --disable-network \
  --disable-avdevice --disable-postproc \
  --disable-x86asm --disable-inline-asm --disable-doc --disable-debug \
  --enable-small --enable-ffmpeg --enable-ffprobe --disable-ffplay \
  --enable-protocol=file,pipe \
  --enable-demuxer=mov,matroska,mpegts,flv,aac,mp3,flac,wav,ogg \
  --enable-muxer=mp4,mov,ipod,matroska,webm,mp3,adts,flac,ogg,wav \
  --enable-parser=aac,h264,hevc,mpeg4video,av1,vp9,vp8,opus,vorbis,flac,mpegaudio \
  --enable-bsf=aac_adtstoasc,h264_mp4toannexb,hevc_mp4toannexb,vp9_metadata,vp9_superframe,vp9_superframe_split,extract_extradata,dump_extradata,null,av1_metadata,opus_metadata,setts \
  --enable-decoder=vp9,av1 \
  --extra-cflags="-Os -ffunction-sections -fdata-sections" \
  --extra-ldflags="-static -static-libgcc -Wl,--gc-sections -s"

make -j"$(nproc 2>/dev/null || echo 4)"

cp ffmpeg.exe ffprobe.exe "$ROOT/bin/"
echo "已安装精简版 ffmpeg / ffprobe 到 $ROOT/bin"
