const fs = require('node:fs');
const path = require('node:path');

const root = fs.realpathSync(path.join(__dirname, '..'));
const outputs = ['dist', 'dist-react'].map(name => path.join(root, name));
const [desktopOutput] = outputs;

try {
  for (const dir of outputs) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || fs.realpathSync(dir) !== dir)) {
      throw new Error(`构建输出路径不是项目内的普通目录：${dir}`);
    }
  }
  if (fs.existsSync(desktopOutput)) {
    const bundledApps = fs.readdirSync(desktopOutput, { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => path.join(desktopOutput, entry.name));
    for (const dir of [desktopOutput, ...bundledApps]) {
      const dataDir = path.join(dir, 'data');
      if (fs.lstatSync(dataDir, { throwIfNoEntry: false })) {
        throw new Error(`请先将便携版资料移出构建目录：${dataDir}`);
      }
    }
  }
  for (const dir of outputs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    console.log(`[构建清理] 已清空 ${path.basename(dir)}`);
  }
} catch (error) {
  console.error(`[构建清理] ${error.message}`);
  process.exitCode = 1;
}
