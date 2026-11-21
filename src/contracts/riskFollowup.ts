import type { RegulationScopeSnapshot } from './regulationScope'
import type { RegulationScopeInput } from './regulationScope'
import type { RiskCandidateCitation } from './riskCandidates'

export const RISK_FOLLOWUP_IPC_CHANNELS = {
  generate: 'generate-risk-followup-candidates',
  adopt: 'adopt-risk-followup-candidate',
} as const

export const CONTROL_HIERARCHIES = ['eliminate', 'substitute', 'engineering', 'administrative', 'ppe'] as const
export const CONTROL_LEVELS = ['company', 'workshop', 'team', 'post'] as const
export const INSPECTION_FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const

export type GenerateRiskFollowupCandidatesInput =
  | { kind: 'control'; riskId: number; regulationScope?: RegulationScopeInput }
  | { kind: 'inspection'; riskId: number; controlMeasureId: number; regulationScope?: RegulationScopeInput }

interface RiskFollowupCandidateBase {
  id: string
  riskId: number
  verification: string
  citations: RiskCandidateCitation[]
  controlLevel: typeof CONTROL_LEVELS[number]
  content: string
  responsibleRole: string
}

export interface ControlFollowupCandidate extends RiskFollowupCandidateBase {
  kind: 'control'
  hierarchy: typeof CONTROL_HIERARCHIES[number]
}

export interface InspectionFollowupCandidate extends RiskFollowupCandidateBase {
  kind: 'inspection'
  controlMeasureId: number
  frequency: typeof INSPECTION_FREQUENCIES[number]
  standard: string
  method: string
}

export type RiskFollowupCandidate = ControlFollowupCandidate | InspectionFollowupCandidate

export interface GenerateRiskFollowupCandidatesResult {
  regulationScope?: RegulationScopeSnapshot
  items: RiskFollowupCandidate[]
}

export interface AdoptRiskFollowupCandidateInput {
  candidateId: string
}

export interface AdoptRiskFollowupCandidateResult {
  kind: RiskFollowupCandidate['kind']
  riskId: number
  itemId: number
}
