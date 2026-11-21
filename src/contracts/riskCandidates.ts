import type { RegulationScopeSnapshot } from './regulationScope'
export type RiskLevel = 'red' | 'orange' | 'yellow' | 'blue'
export type HazardCategory = 'energy' | 'material' | 'behavior' | 'environment'

export interface RiskCandidateCitation {
  articleId: string
  regulationName: string
  articleNumber: string
  excerpt: string
}

export interface RiskCandidate {
  id: string
  activityId: number
  hazardSource: string
  hazardCategory: HazardCategory
  accidentType: string
  verification: string
  citations: RiskCandidateCitation[]
}

export interface GenerateRiskCandidatesResult {
  regulationScope?: RegulationScopeSnapshot
  activityId: number
  items: RiskCandidate[]
}

export interface AdoptRiskCandidateInput {
  candidateId: string
  l: number
  e: number
  c: number
}

export interface AdoptRiskCandidateResult {
  riskId: number
  activityId: number
  lecD: number
  riskLevel: RiskLevel
}

export function calculateRiskCandidateLec(l: number, e: number, c: number): { lecD: number; riskLevel: RiskLevel } {
  const lecD = l * e * c
  return { lecD, riskLevel: lecD > 160 ? 'red' : lecD > 70 ? 'orange' : lecD > 20 ? 'yellow' : 'blue' }
}
export const RISK_CANDIDATE_IPC_CHANNELS = {
  generate: 'generate-risk-candidates',
  adopt: 'adopt-risk-candidate',
} as const

