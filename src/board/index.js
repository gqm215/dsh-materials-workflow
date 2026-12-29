/**
 * Task board public surface (spec §2.3, §3.8, §6.2).
 */
export {
  taskAction,
  boardStructureState,
  TASK_ACTIONS,
  TASK_WRITE_ACTIONS,
  TASK_STATUSES,
  TASK_KINDS,
  TASK_ROLES,
  DEFAULT_MAX_ATTEMPTS,
  PROTECTED_ARTIFACT_PREFIXES,
} from './board.js';
export {
  BOARD_KIND,
  BOARD_SCHEMA_VERSION,
  readBoard,
  writeBoard,
  emptyBoard,
  computeScopeHash,
  listVerifyTasks,
  verifyTaskStats,
  materializeVerifyTasks,
  reopenVerifyTasks,
  verifyReportFile,
  verificationsDir,
  boardFile,
} from '../run/board-lite.js';
