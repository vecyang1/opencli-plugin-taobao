# opencli-plugin-taobao Agent Constitution

本仓库是淘宝 / 天猫 OpenCLI 适配器的**唯一事实来源 (Single Source of Truth, SSOT)**。

## 适配器修改与部署铁律 (防运行态漂移)
1. **严禁直接修改运行态目录** `~/.opencli/clis/taobao/*.js`。所有修复、增强与新增命令必须先修改本仓库 `clis/taobao/*.js`。
2. **OpenCLI 不加载软链接**：必须使用实文件复制部署。每次修改 `clis/taobao/*.js` 后，务必执行：
   ```bash
   npm test && npm run install-adapters
   ```
3. **测试门禁**：`tests/adapter_scripts.test.js` 会在本地存在 `~/.opencli/clis/taobao` 时强制校验源码与运行态的 SHA-256 字节一致性，发现漂移即阻断。
4. **回写闭环**：若巡检发现运行态目录被热修而源码滞后，必须立即将有效修复回写至 `clis/taobao/`、补充对应单元测试并更新 `CHANGELOG.md`。
