/**
 * 工厂地图服务
 * 支持三种导入方式：CAD/DWG 文件、图片标注、手动配置
 */

import { FactoryZone } from '../types';

// CAD/DWG 解析结果
export interface CADParseResult {
  zones: CADZone[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface CADZone {
  id: string;
  name: string;
  type: string;
  points: Array<{ x: number; y: number }>;
  layer: string;
  properties: Record<string, any>;
}

// 图片标注数据
export interface ImageAnnotation {
  zones: ImageZone[];
  imageUrl: string;
  imageSize: { width: number; height: number };
}

export interface ImageZone {
  id: string;
  name: string;
  type: string;
  points: Array<{ x: number; y: number }>;
  color: string;
  label: string;
}

// 手动配置数据
export interface ManualZoneConfig {
  name: string;
  type: string;
  parentZoneId?: string;
  description?: string;
  riskLevel: number;
  boundaryData?: {
    type: 'rectangle' | 'polygon' | 'circle';
    points?: Array<{ x: number; y: number }>;
    center?: { x: number; y: number };
    radius?: number;
    width?: number;
    height?: number;
  };
}

// 工厂地图数据
export interface FactoryMapData {
  zones: FactoryZone[];
  metadata: {
    source: 'cad' | 'image' | 'manual';
    importDate: number;
    version: string;
    bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  };
}

/**
 * 解析 CAD/DWG 文件
 * 注意：实际的 CAD 解析需要专门的库（如 dxf-parser）
 * 这里提供基本的 DXF 格式支持
 */
export async function parseCADFile(filePath: string): Promise<CADParseResult> {
  // 读取文件内容
  const fs = require('fs-extra');
  const content = await fs.readFile(filePath, 'utf-8');

  // 根据文件扩展名选择解析器
  if (filePath.endsWith('.dxf')) {
    return parseDXF(content);
  } else if (filePath.endsWith('.json')) {
    // 支持 JSON 格式的 CAD 数据
    return parseCADJson(content);
  }

  throw new Error('不支持的 CAD 文件格式，请使用 .dxf 或 .json 格式');
}

/**
 * 解析 DXF 文件
 * 基本的 DXF 格式解析，提取图层和多边形数据
 */
function parseDXF(content: string): CADParseResult {
  const zones: CADZone[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  // 简单的 DXF 解析逻辑
  // 实际项目中应使用专业的 DXF 解析库
  const lines = content.split('\n');
  let currentSection = '';
  let currentEntity: any = null;
  let id = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    // 识别段落
    if (line === 'SECTION') {
      const nextLine = lines[i + 1]?.trim();
      if (nextLine === '2') {
        currentSection = lines[i + 2]?.trim() || '';
      }
    }

    // 在 ENTITIES 段落中提取实体
    if (currentSection === 'ENTITIES') {
      if (line === 'LWPOLYLINE' || line === 'POLYLINE') {
        currentEntity = {
          type: 'polyline',
          points: [],
          layer: '0',
        };
      } else if (line === 'CIRCLE') {
        currentEntity = {
          type: 'circle',
          center: null,
          radius: 0,
          layer: '0',
        };
      } else if (currentEntity) {
        // 解析属性
        if (line === '8') {
          currentEntity.layer = lines[i + 1]?.trim() || '0';
        } else if (line === '10' && currentEntity.type === 'polyline') {
          const x = parseFloat(lines[i + 1]?.trim() || '0');
          const y = parseFloat(lines[i + 3]?.trim() || '0');
          currentEntity.points.push({ x, y });
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
        }

        // 实体结束
        if (line === 'ENDSEC' || line === '0') {
          if (currentEntity.type === 'polyline' && currentEntity.points.length >= 3) {
            zones.push({
              id: `zone-${++id}`,
              name: `区域 ${id}`,
              type: guessZoneType(currentEntity.layer),
              points: currentEntity.points,
              layer: currentEntity.layer,
              properties: {},
            });
          }
          currentEntity = null;
        }
      }
    }
  }

  return {
    zones,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * 解析 JSON 格式的 CAD 数据
 */
function parseCADJson(content: string): CADParseResult {
  const data = JSON.parse(content);

  if (!data.zones || !Array.isArray(data.zones)) {
    throw new Error('无效的 JSON CAD 数据格式');
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  const zones: CADZone[] = data.zones.map((zone: any, index: number) => {
    // 更新边界
    if (zone.points) {
      zone.points.forEach((p: any) => {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      });
    }

    return {
      id: zone.id || `zone-${index + 1}`,
      name: zone.name || `区域 ${index + 1}`,
      type: zone.type || 'unknown',
      points: zone.points || [],
      layer: zone.layer || '0',
      properties: zone.properties || {},
    };
  });

  return {
    zones,
    bounds: { minX, minY, maxX, maxY },
  };
}

/**
 * 根据图层名称猜测区域类型
 */
function guessZoneType(layer: string): string {
  const layerLower = layer.toLowerCase();

  if (layerLower.includes('production') || layerLower.includes('生产')) {
    return '生产区';
  } else if (layerLower.includes('warehouse') || layerLower.includes('仓储') || layerLower.includes('仓库')) {
    return '仓储区';
  } else if (layerLower.includes('office') || layerLower.includes('办公')) {
    return '办公区';
  } else if (layerLower.includes('storage') || layerLower.includes('储罐')) {
    return '储罐区';
  } else if (layerLower.includes('utility') || layerLower.includes('公用')) {
    return '公用工程区';
  } else if (layerLower.includes('hazard') || layerLower.includes('危险')) {
    return '危险品区';
  }

  return '其他';
}

/**
 * 将 CAD 解析结果转换为工厂区域数据
 */
export function convertCADToZones(cadResult: CADParseResult, baseZoneId?: string): Omit<FactoryZone, 'id' | 'createdAt' | 'updatedAt'>[] {
  return cadResult.zones.map(zone => ({
    zoneName: zone.name,
    zoneType: zone.type,
    parentZoneId: baseZoneId || null,
    boundaryData: {
      type: 'polygon',
      points: zone.points,
      layer: zone.layer,
      properties: zone.properties,
    },
    riskLevel: getRiskLevelByType(zone.type),
    description: `从 CAD 文件导入 - 图层: ${zone.layer}`,
  }));
}

/**
 * 解析图片标注数据
 */
export function parseImageAnnotation(annotationJson: string): ImageAnnotation {
  const data = JSON.parse(annotationJson);

  if (!data.zones || !Array.isArray(data.zones)) {
    throw new Error('无效的图片标注数据格式');
  }

  return {
    zones: data.zones,
    imageUrl: data.imageUrl || '',
    imageSize: data.imageSize || { width: 0, height: 0 },
  };
}

/**
 * 将图片标注转换为工厂区域数据
 */
export function convertImageAnnotationToZones(annotation: ImageAnnotation, baseZoneId?: string): Omit<FactoryZone, 'id' | 'createdAt' | 'updatedAt'>[] {
  return annotation.zones.map(zone => ({
    zoneName: zone.name,
    zoneType: zone.type || '其他',
    parentZoneId: baseZoneId || null,
    boundaryData: {
      type: 'polygon',
      points: zone.points,
      color: zone.color,
      label: zone.label,
      imageUrl: annotation.imageUrl,
      imageSize: annotation.imageSize,
    },
    riskLevel: getRiskLevelByType(zone.type),
    description: `从图片标注导入 - ${zone.label}`,
  }));
}

/**
 * 创建手动配置的区域
 */
export function createManualZone(config: ManualZoneConfig): Omit<FactoryZone, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    zoneName: config.name,
    zoneType: config.type,
    parentZoneId: config.parentZoneId || null,
    boundaryData: config.boundaryData || null,
    riskLevel: config.riskLevel,
    description: config.description || '手动创建的区域',
  };
}

/**
 * 根据区域类型获取默认风险等级
 */
function getRiskLevelByType(type: string): number {
  const typeLower = type.toLowerCase();

  if (typeLower.includes('危险') || typeLower.includes('hazard')) {
    return 5;
  } else if (typeLower.includes('生产') || typeLower.includes('production')) {
    return 4;
  } else if (typeLower.includes('仓储') || typeLower.includes('warehouse') || typeLower.includes('储罐')) {
    return 3;
  } else if (typeLower.includes('公用') || typeLower.includes('utility')) {
    return 2;
  } else if (typeLower.includes('办公') || typeLower.includes('office')) {
    return 1;
  }

  return 2; // 默认中等风险
}

/**
 * 导出工厂地图数据
 */
export async function exportFactoryMap(zones: FactoryZone[], filePath: string): Promise<void> {
  const fs = require('fs-extra');

  const mapData: FactoryMapData = {
    zones,
    metadata: {
      source: 'manual',
      importDate: Date.now(),
      version: '1.0.0',
    },
  };

  await fs.writeJson(filePath, mapData, { spaces: 2 });
}

/**
 * 导入工厂地图数据
 */
export async function importFactoryMap(filePath: string): Promise<FactoryMapData> {
  const fs = require('fs-extra');

  const data = await fs.readJson(filePath);

  if (!data.zones || !Array.isArray(data.zones)) {
    throw new Error('无效的工厂地图数据格式');
  }

  return data as FactoryMapData;
}

/**
 * 生成图片标注模板
 */
export function generateAnnotationTemplate(imageWidth: number, imageHeight: number): ImageAnnotation {
  return {
    zones: [],
    imageUrl: '',
    imageSize: { width: imageWidth, height: imageHeight },
  };
}

/**
 * 验证区域边界数据
 */
export function validateBoundaryData(boundaryData: any): boolean {
  if (!boundaryData) return true; // 允许为空

  if (!boundaryData.type) return false;

  switch (boundaryData.type) {
    case 'polygon':
      return Array.isArray(boundaryData.points) && boundaryData.points.length >= 3;
    case 'rectangle':
      return boundaryData.width > 0 && boundaryData.height > 0;
    case 'circle':
      return boundaryData.radius > 0;
    default:
      return false;
  }
}
