/**
 * 设备管理服务
 * 支持内置设备台账和外部系统对接
 */

import { EquipmentAsset } from '../types';

// 外部系统配置
export interface ExternalSystemConfig {
  id: string;
  name: string;
  type: 'api' | 'database' | 'file';
  endpoint?: string;
  apiKey?: string;
  connectionString?: string;
  filePath?: string;
  syncInterval?: number; // 同步间隔（分钟）
  lastSyncTime?: number;
  enabled: boolean;
}

// 外部设备数据
export interface ExternalEquipment {
  externalId: string;
  name: string;
  code: string;
  type: string;
  status: string;
  location: string;
  lastMaintenance: number;
  nextMaintenance: number;
  metadata: Record<string, any>;
}

// 设备同步结果
export interface SyncResult {
  success: boolean;
  imported: number;
  updated: number;
  failed: number;
  errors: string[];
  timestamp: number;
}

// 设备状态映射
const STATUS_MAPPING: Record<string, EquipmentAsset['status']> = {
  'normal': 'normal',
  'running': 'normal',
  'active': 'normal',
  'maintenance': 'maintenance',
  'repair': 'maintenance',
  'under_repair': 'maintenance',
  'out_of_service': 'out_of_service',
  'decommissioned': 'out_of_service',
  'inactive': 'out_of_service',
  '停用': 'out_of_service',
  '维修中': 'maintenance',
  '正常': 'normal',
  '运行中': 'normal',
};

/**
 * 从外部系统获取设备列表
 */
export async function fetchEquipmentFromExternalSystem(
  config: ExternalSystemConfig
): Promise<ExternalEquipment[]> {
  switch (config.type) {
    case 'api':
      return fetchFromAPI(config);
    case 'database':
      return fetchFromDatabase(config);
    case 'file':
      return fetchFromFile(config);
    default:
      throw new Error(`不支持的外部系统类型: ${config.type}`);
  }
}

/**
 * 从 API 获取设备数据
 */
async function fetchFromAPI(config: ExternalSystemConfig): Promise<ExternalEquipment[]> {
  if (!config.endpoint) {
    throw new Error('未配置 API 端点');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (config.apiKey) {
    headers['Authorization'] = `Bearer ${config.apiKey}`;
  }

  const response = await fetch(config.endpoint, {
    method: 'GET',
    headers,
  });

  if (!response.ok) {
    throw new Error(`API 请求失败: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();

  // 假设 API 返回格式为 { equipment: [...] } 或直接返回数组
  const equipmentList = Array.isArray(data) ? data : data.equipment || data.data || [];

  return equipmentList.map((item: any) => ({
    externalId: item.id || item.externalId || item.equipment_id,
    name: item.name || item.equipment_name || '',
    code: item.code || item.equipment_code || '',
    type: item.type || item.equipment_type || '',
    status: item.status || 'normal',
    location: item.location || item.location_name || '',
    lastMaintenance: parseDate(item.last_maintenance || item.lastMaintenanceDate),
    nextMaintenance: parseDate(item.next_maintenance || item.nextMaintenanceDate),
    metadata: item,
  }));
}

/**
 * 从数据库获取设备数据
 * 注意：这里提供示例实现，实际需要根据具体数据库类型调整
 */
async function fetchFromDatabase(config: ExternalSystemConfig): Promise<ExternalEquipment[]> {
  // 这里是示例实现，实际需要使用数据库驱动
  // 例如：mysql2, pg, mssql 等

  if (!config.connectionString) {
    throw new Error('未配置数据库连接字符串');
  }

  // 示例：返回空数组，实际实现需要连接数据库并查询
  console.warn('数据库连接功能需要根据具体数据库类型实现');

  return [];
}

/**
 * 从文件获取设备数据
 */
async function fetchFromFile(config: ExternalSystemConfig): Promise<ExternalEquipment[]> {
  if (!config.filePath) {
    throw new Error('未配置文件路径');
  }

  const fs = require('fs-extra');
  const path = require('path');

  const ext = path.extname(config.filePath).toLowerCase();

  if (ext === '.json') {
    return fetchFromJsonFile(config.filePath);
  } else if (ext === '.csv') {
    return fetchFromCsvFile(config.filePath);
  } else if (ext === '.xlsx' || ext === '.xls') {
    return fetchFromExcelFile(config.filePath);
  }

  throw new Error(`不支持的文件格式: ${ext}`);
}

/**
 * 从 JSON 文件获取设备数据
 */
async function fetchFromJsonFile(filePath: string): Promise<ExternalEquipment[]> {
  const fs = require('fs-extra');
  const data = await fs.readJson(filePath);

  const equipmentList = Array.isArray(data) ? data : data.equipment || data.data || [];

  return equipmentList.map((item: any) => ({
    externalId: item.id || item.externalId || '',
    name: item.name || '',
    code: item.code || '',
    type: item.type || '',
    status: item.status || 'normal',
    location: item.location || '',
    lastMaintenance: parseDate(item.lastMaintenance),
    nextMaintenance: parseDate(item.nextMaintenance),
    metadata: item,
  }));
}

/**
 * 从 CSV 文件获取设备数据
 */
async function fetchFromCsvFile(filePath: string): Promise<ExternalEquipment[]> {
  const fs = require('fs-extra');
  const content = await fs.readFile(filePath, 'utf-8');

  const lines = content.split('\n').filter((line: string) => line.trim());
  if (lines.length < 2) {
    return [];
  }

  const headers = lines[0].split(',').map((h: string) => h.trim().replace(/"/g, ''));
  const result: ExternalEquipment[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCSVLine(lines[i]);
    const item: Record<string, string> = {};

    headers.forEach((header: string, index: number) => {
      item[header] = values[index] || '';
    });

    result.push({
      externalId: item.id || item.externalId || `row-${i}`,
      name: item.name || item.equipment_name || '',
      code: item.code || item.equipment_code || '',
      type: item.type || item.equipment_type || '',
      status: item.status || 'normal',
      location: item.location || '',
      lastMaintenance: parseDate(item.lastMaintenance || item.last_maintenance),
      nextMaintenance: parseDate(item.nextMaintenance || item.next_maintenance),
      metadata: item,
    });
  }

  return result;
}

/**
 * 解析 CSV 行（处理引号内的逗号）
 */
function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  result.push(current.trim());
  return result;
}

/**
 * 从 Excel 文件获取设备数据
 */
async function fetchFromExcelFile(filePath: string): Promise<ExternalEquipment[]> {
  // 需要使用 exceljs 或类似库
  // 这里提供基本实现框架
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    return [];
  }

  const headers: string[] = [];
  const result: ExternalEquipment[] = [];

  worksheet.eachRow((row: any, rowNumber: number) => {
    if (rowNumber === 1) {
      // 读取表头
      row.eachCell((cell: any, colNumber: number) => {
        headers[colNumber] = String(cell.value || '').trim();
      });
    } else {
      // 读取数据
      const item: Record<string, string> = {};
      row.eachCell((cell: any, colNumber: number) => {
        const header = headers[colNumber];
        if (header) {
          item[header] = String(cell.value || '').trim();
        }
      });

      result.push({
        externalId: item.id || item.externalId || `row-${rowNumber}`,
        name: item.name || item.equipment_name || '',
        code: item.code || item.equipment_code || '',
        type: item.type || item.equipment_type || '',
        status: item.status || 'normal',
        location: item.location || '',
        lastMaintenance: parseDate(item.lastMaintenance || item.last_maintenance),
        nextMaintenance: parseDate(item.nextMaintenance || item.next_maintenance),
        metadata: item,
      });
    }
  });

  return result;
}

/**
 * 解析日期
 */
function parseDate(value: any): number {
  if (!value) return 0;

  if (typeof value === 'number') {
    return value;
  }

  const date = new Date(value);
  return isNaN(date.getTime()) ? 0 : date.getTime();
}

/**
 * 映射外部设备状态到内部状态
 */
function mapEquipmentStatus(externalStatus: string): EquipmentAsset['status'] {
  const normalizedStatus = externalStatus.toLowerCase().trim();
  return STATUS_MAPPING[normalizedStatus] || 'normal';
}

/**
 * 同步外部设备数据到本地
 */
export async function syncEquipmentFromExternalSystem(
  config: ExternalSystemConfig,
  existingEquipment: EquipmentAsset[],
  createEquipment: (data: any) => Promise<EquipmentAsset>,
  updateEquipment: (id: string, updates: any) => Promise<EquipmentAsset>
): Promise<SyncResult> {
  const result: SyncResult = {
    success: true,
    imported: 0,
    updated: 0,
    failed: 0,
    errors: [],
    timestamp: Date.now(),
  };

  try {
    const externalEquipment = await fetchEquipmentFromExternalSystem(config);

    // 创建外部 ID 到本地设备的映射
    const existingMap = new Map<string, EquipmentAsset>();
    existingEquipment.forEach(e => {
      if (e.equipmentCode) {
        existingMap.set(e.equipmentCode, e);
      }
    });

    for (const extEquipment of externalEquipment) {
      try {
        const existing = existingMap.get(extEquipment.code);

        if (existing) {
          // 更新现有设备
          await updateEquipment(existing.id, {
            equipmentName: extEquipment.name,
            equipmentType: extEquipment.type,
            status: mapEquipmentStatus(extEquipment.status),
            description: `从外部系统同步 - ${JSON.stringify(extEquipment.metadata)}`,
          });
          result.updated++;
        } else {
          // 创建新设备
          await createEquipment({
            equipmentName: extEquipment.name,
            equipmentCode: extEquipment.code,
            equipmentType: extEquipment.type,
            status: mapEquipmentStatus(extEquipment.status),
            lastMaintenanceDate: extEquipment.lastMaintenance,
            nextMaintenanceDate: extEquipment.nextMaintenance,
            description: `从外部系统同步 - ${JSON.stringify(extEquipment.metadata)}`,
          });
          result.imported++;
        }
      } catch (error: any) {
        result.failed++;
        result.errors.push(`设备 ${extEquipment.name}: ${error.message}`);
      }
    }

    result.success = result.failed === 0;
  } catch (error: any) {
    result.success = false;
    result.errors.push(`同步失败: ${error.message}`);
  }

  return result;
}

/**
 * 导出设备数据
 */
export async function exportEquipmentData(
  equipment: EquipmentAsset[],
  filePath: string,
  format: 'json' | 'csv' | 'xlsx'
): Promise<void> {
  const fs = require('fs-extra');

  switch (format) {
    case 'json':
      await fs.writeJson(filePath, equipment, { spaces: 2 });
      break;

    case 'csv':
      const csvContent = convertToCSV(equipment);
      await fs.writeFile(filePath, csvContent, 'utf-8');
      break;

    case 'xlsx':
      await exportToExcel(equipment, filePath);
      break;

    default:
      throw new Error(`不支持的导出格式: ${format}`);
  }
}

/**
 * 转换为 CSV 格式
 */
function convertToCSV(equipment: EquipmentAsset[]): string {
  const headers = [
    'ID',
    '设备名称',
    '设备编号',
    '设备类型',
    '状态',
    '区域',
    '上次维护',
    '下次维护',
    '描述',
    '创建时间',
    '更新时间',
  ];

  const rows = equipment.map(e => [
    e.id,
    e.equipmentName,
    e.equipmentCode || '',
    e.equipmentType || '',
    e.status,
    e.locationZoneId || '',
    e.lastMaintenanceDate ? new Date(e.lastMaintenanceDate).toISOString() : '',
    e.nextMaintenanceDate ? new Date(e.nextMaintenanceDate).toISOString() : '',
    e.description || '',
    new Date(e.createdAt).toISOString(),
    new Date(e.updatedAt).toISOString(),
  ]);

  const csvRows = [headers.join(',')];

  rows.forEach(row => {
    const values = row.map(value => {
      const escaped = String(value).replace(/"/g, '""');
      return `"${escaped}"`;
    });
    csvRows.push(values.join(','));
  });

  return csvRows.join('\n');
}

/**
 * 导出到 Excel
 */
async function exportToExcel(equipment: EquipmentAsset[], filePath: string): Promise<void> {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('设备台账');

  // 添加表头
  worksheet.columns = [
    { header: 'ID', key: 'id', width: 36 },
    { header: '设备名称', key: 'equipmentName', width: 30 },
    { header: '设备编号', key: 'equipmentCode', width: 20 },
    { header: '设备类型', key: 'equipmentType', width: 20 },
    { header: '状态', key: 'status', width: 15 },
    { header: '区域', key: 'locationZoneId', width: 20 },
    { header: '上次维护', key: 'lastMaintenanceDate', width: 20 },
    { header: '下次维护', key: 'nextMaintenanceDate', width: 20 },
    { header: '描述', key: 'description', width: 40 },
    { header: '创建时间', key: 'createdAt', width: 20 },
    { header: '更新时间', key: 'updatedAt', width: 20 },
  ];

  // 添加数据
  equipment.forEach(e => {
    worksheet.addRow({
      ...e,
      lastMaintenanceDate: e.lastMaintenanceDate ? new Date(e.lastMaintenanceDate).toLocaleDateString() : '',
      nextMaintenanceDate: e.nextMaintenanceDate ? new Date(e.nextMaintenanceDate).toLocaleDateString() : '',
      createdAt: new Date(e.createdAt).toLocaleDateString(),
      updatedAt: new Date(e.updatedAt).toLocaleDateString(),
    });
  });

  // 设置表头样式
  worksheet.getRow(1).font = { bold: true };

  await workbook.xlsx.writeFile(filePath);
}

/**
 * 验证外部系统配置
 */
export async function validateExternalSystemConfig(config: ExternalSystemConfig): Promise<{ valid: boolean; error?: string }> {
  try {
    switch (config.type) {
      case 'api':
        if (!config.endpoint) {
          return { valid: false, error: '未配置 API 端点' };
        }
        // 尝试连接测试
        const response = await fetch(config.endpoint, {
          method: 'HEAD',
          headers: config.apiKey ? { 'Authorization': `Bearer ${config.apiKey}` } : {},
        });
        if (!response.ok && response.status !== 405) {
          return { valid: false, error: `API 连接失败: ${response.status}` };
        }
        break;

      case 'database':
        if (!config.connectionString) {
          return { valid: false, error: '未配置数据库连接字符串' };
        }
        break;

      case 'file':
        if (!config.filePath) {
          return { valid: false, error: '未配置文件路径' };
        }
        const fs = require('fs-extra');
        if (!await fs.pathExists(config.filePath)) {
          return { valid: false, error: '文件不存在' };
        }
        break;
    }

    return { valid: true };
  } catch (error: any) {
    return { valid: false, error: error.message };
  }
}
