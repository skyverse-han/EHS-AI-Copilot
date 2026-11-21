import path from 'path';
import fs from 'fs-extra';

/**
 * 路径安全相关错误类型
 */
export class PathSecurityError extends Error {
  constructor(
    message: string,
    public readonly code: 'PATH_TRAVERSAL' | 'INVALID_PATH' | 'PATH_OUTSIDE_ALLOWED'
  ) {
    super(message);
    this.name = 'PathSecurityError';
  }
}

/**
 * 路径安全验证配置
 */
export interface PathValidationOptions {
  /** 是否允许相对路径（默认不允许） */
  allowRelativePath?: boolean;
  /** 是否检查路径存在性 */
  checkExists?: boolean;
  /** 允许的基础路径（用于检查路径是否在允许范围内） */
  allowedBasePath?: string;
  /** 多个允许的根目录；与 allowedBasePath 的判断规则相同 */
  allowedBasePaths?: string[];
  /** 对用户原生文件对话框明确选中的路径放宽根目录限制 */
  allowExplicitSelection?: boolean;
  /** 仅在已由上层对话框授权时使用；不会被字符串输入自行开启 */
  explicitlySelectedPaths?: string[];
  /** 校验现有路径的真实路径，防止符号链接逃逸（默认开启） */
  rejectSymlinkEscape?: boolean;
}

function hasTraversalSegment(inputPath: string): boolean {
  // Windows accepts both separators; checking raw segments before resolve is
  // necessary because path.resolve would erase a traversal component.
  return inputPath.split(/[\\/]+/).some(segment => segment === '..');
}

function hasWindowsAlternateDataStream(inputPath: string): boolean {
  if (process.platform !== 'win32') return false;
  // A colon is valid only in the drive prefix. Any later colon selects an
  // alternate data stream (for example `report.txt:payload`).
  const withoutDrive = /^[a-z]:[\\/]/i.test(inputPath)
    ? inputPath.slice(2)
    : inputPath;
  return withoutDrive.includes(':');
}

function isWithin(basePath: string, candidatePath: string): boolean {
  const relative = path.relative(basePath, candidatePath);
  return relative === '' || (relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative));
}

function realPathOrNearestExisting(inputPath: string): string {
  let current = path.resolve(inputPath);
  const suffix: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return current;
    suffix.unshift(path.basename(current));
    current = parent;
  }
  let resolved = fs.realpathSync.native(current);
  for (const part of suffix) resolved = path.join(resolved, part);
  return path.resolve(resolved);
}

/**
 * 验证路径安全性，防止路径遍历攻击
 *
 * 统一的安全验证逻辑，替代各模块中重复且不一致的路径检查。
 * 注意：必须在 path.resolve 之前检查 `..`，因为 resolve 会消除遍历序列。
 *
 * @param inputPath 待验证的路径
 * @param options 验证选项
 * @returns 标准化后的绝对路径
 * @throws PathSecurityError 当路径不安全时抛出
 */
export function validateSecurePath(
  inputPath: string,
  options: PathValidationOptions = {}
): string {
  const {
    allowRelativePath = false,
    checkExists = false,
    allowedBasePath,
    allowedBasePaths = [],
    allowExplicitSelection = false,
    explicitlySelectedPaths = [],
    rejectSymlinkEscape = true,
  } = options;

  // 1. 基本路径验证
  if (!inputPath || typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new PathSecurityError('路径不能为空', 'INVALID_PATH');
  }

  if (inputPath.includes('\0')) {
    throw new PathSecurityError('路径包含非法字符', 'INVALID_PATH');
  }

  if (/[\x01-\x1f]/.test(inputPath) || hasWindowsAlternateDataStream(inputPath)) {
    throw new PathSecurityError('路径包含非法字符', 'INVALID_PATH');
  }

  // 2. 在 resolve/normalize 之前检查真正的 .. 段，避免误伤合法名称
  //（例如 report..backup.txt），并同时覆盖跨平台分隔符。
  if (hasTraversalSegment(inputPath)) {
    throw new PathSecurityError(
      `路径包含非法字符（路径遍历攻击风险）: ${inputPath}`,
      'PATH_TRAVERSAL'
    );
  }

  // 3. 检查是否为绝对路径
  if (!allowRelativePath && !path.isAbsolute(inputPath)) {
    throw new PathSecurityError(
      `只允许绝对路径: ${inputPath}`,
      'INVALID_PATH'
    );
  }

  // 4. 解析为绝对路径。Windows 下用 path.resolve 处理盘符和 UNC。
  const absolutePath = path.resolve(inputPath);

  const normalizedExplicit = explicitlySelectedPaths.map(item => path.resolve(item));
  const explicitlySelected = allowExplicitSelection
    && normalizedExplicit.some(item => path.resolve(item) === absolutePath);

  // 5. 检查路径是否在允许的范围内，使用 relative 而不是字符串前缀，
  // 避免 /allowed-evidence 被误判为 /allowed 的子目录。
  const basePaths = [
    ...(allowedBasePath ? [allowedBasePath] : []),
    ...allowedBasePaths,
  ].filter(Boolean);
  if (basePaths.length > 0 && !explicitlySelected) {
    const bases = basePaths.map(base => path.resolve(base));
    const candidate = rejectSymlinkEscape ? realPathOrNearestExisting(absolutePath) : absolutePath;
    const inside = bases.some(base => {
      const canonicalBase = rejectSymlinkEscape ? realPathOrNearestExisting(base) : base;
      return isWithin(canonicalBase, candidate);
    });
    if (!inside) {
      throw new PathSecurityError(`路径超出允许范围: ${inputPath}`, 'PATH_OUTSIDE_ALLOWED');
    }
  }

  // 6. 即使路径被显式选择，也拒绝从允许根目录中的符号链接逃逸。
  // 该检查只针对提供了允许根目录的调用；原生对话框可以选择外部文件，
  // 但其真实目标仍必须是一个普通文件/目录，而不能借此穿越到未知链接。
  if (rejectSymlinkEscape && !explicitlySelected && basePaths.length > 0) {
    const candidate = realPathOrNearestExisting(absolutePath);
    if (!basePaths.some(base => isWithin(realPathOrNearestExisting(base), candidate))) {
      throw new PathSecurityError(`路径通过符号链接逃出允许范围: ${inputPath}`, 'PATH_OUTSIDE_ALLOWED');
    }
  }

  // 7. 检查路径存在性（可选）
  if (checkExists && !fs.existsSync(absolutePath)) {
    throw new PathSecurityError(
      `路径不存在: ${inputPath}`,
      'INVALID_PATH'
    );
  }

  return absolutePath;
}

/**
 * 验证并创建安全目录路径
 * @param dirPath 目录路径
 * @param options 验证选项
 * @returns 标准化后的绝对路径
 */
export async function validateAndCreateDir(
  dirPath: string,
  options: PathValidationOptions = {}
): Promise<string> {
  const securePath = validateSecurePath(dirPath, options);

  try {
    await fs.ensureDir(securePath);
    return securePath;
  } catch (error: any) {
    throw new PathSecurityError(
      `无法创建目录: ${error.message}`,
      'INVALID_PATH'
    );
  }
}

/**
 * 验证文件路径安全性
 * @param filePath 文件路径
 * @param options 验证选项
 * @returns 标准化后的绝对路径
 */
export function validateSecureFilePath(
  filePath: string,
  options: PathValidationOptions = {}
): string {
  const securePath = validateSecurePath(filePath, options);

  // 额外的文件路径验证
  const filename = path.basename(securePath);
  if (filename === '' || filename === '.' || filename === '..') {
    throw new PathSecurityError(
      `无效的文件名: ${filePath}`,
      'INVALID_PATH'
    );
  }

  return securePath;
}
