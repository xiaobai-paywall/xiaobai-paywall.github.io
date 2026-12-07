#!/bin/zsh
# 双击一次：登录后自动监视素材和提示词，有改动就上传到 GitHub。
cd "${0:A:h}" || exit 1
label="com.xiaobai.paywall-upload"
plist="$HOME/Library/LaunchAgents/${label}.plist"
uid=$(id -u)
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Library/Frameworks/Python.framework/Versions/3.14/bin/python3</string>
    <string>${PWD}/自动上传到GitHub.py</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${PWD}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/paywall-upload.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/paywall-upload.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/${uid}/${label}" 2>/dev/null
launchctl bootstrap "gui/${uid}" "$plist" || exit 1
echo "已开始。在这台电脑上点网页里的添加，就会上传到 GitHub 并重新部署网站。"
echo "日志：~/Library/Logs/paywall-upload.log"
echo
read -k 1 "?按任意键关闭…"
