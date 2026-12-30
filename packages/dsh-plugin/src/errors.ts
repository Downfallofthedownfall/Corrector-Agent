import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Stable codes for expected tool failures (the model sees the message). */
export type CorrectorErrorCode =
  | 'JOB_ID_INVALID'
  | 'JOB_NOT_FOUND'
  | 'JOB_NOT_RUNNING'
  | 'JOB_CORRUPT'
  | 'PATH_OUTSIDE_WORKTREE'
  | 'FILE_NOT_FOUND'
  | 'FILE_TYPE_UNSUPPORTED'
  | 'EXTRACT_FAILED'
  | 'RENDER_FAILED'
  | 'OCR_UNAVAILABLE'
  | 'OCR_FAILED'
  | 'TOO_MANY_PAGES'
  | 'INVALID_PAGES'
  | 'PAGE_OUT_OF_RANGE'
  | 'VISION_NOT_NEEDED'
  | 'VALIDATION_FAILED'
  | 'UNKNOWN_ID'
  | 'NO_STRUCTURE'
  | 'SANDBOX_UNAVAILABLE'
  | 'COMPUTE_FAILED'

export class CorrectorToolError extends HarnessError {
  constructor(message: string, code: CorrectorErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CorrectorToolError'
  }
}
