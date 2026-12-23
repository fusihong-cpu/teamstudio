# 参与贡献（Contributing）

欢迎提交 Issue 与 Pull Request！

## 提交前安全与脱敏清单（必读）

1. **绝不提交任何个人数据或凭据**：不要提交 API Key、Token、Cookie、`.dpapi`、`.credentials.yaml`、`studio*.json`、真实邮箱、个人域名或本机绝对路径（如 `C:\Users\<你的用户名>`）。
2. **面板前端同步**：修改 `ui/` 下任何文件后，请运行 `node build-view.cjs` 同步生成 `app/server/studio.html`，并在提交前运行 `node build-view.cjs --verify` 确认一致。
3. **离线可验证**：所有新增测试应完全离线运行（`external=0`、`modelCalls=0`），使用临时隔离目录与 `.invalid` / `127.0.0.1` 合成端点。
4. **保持默认零信任**：任何新接入的外部模型或自动化通道必须默认关闭，并由用户在自己机器上显式配置启用。
