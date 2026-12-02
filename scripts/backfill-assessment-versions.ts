import { connectMongo, disconnectMongo } from '../src/config/db';
import { sessionRepository } from '../src/modules/academics/session.repository';
import { structureRepository } from '../src/modules/academics/structure.repository';
import { assessmentRepository } from '../src/modules/assessment/assessment.repository';
import { createAssessmentService } from '../src/modules/assessment/assessment.service';
import { logAuditPort } from '../src/modules/audit/audit.port';
import { scoreRepository } from '../src/modules/results/score.repository';
import { settingsRepository } from '../src/modules/settings/settings.repository';

const say = (text = ''): void => {
  process.stdout.write(`${text}\n`);
};

/**
 * Run once after deploying assessment versions. Safe to run again: it changes nothing that is already done.
 *  1. Makes version 1 from the grading scale the school already uses.
 *  2. Marks every score entered before versions existed as belonging to version 1.
 * Until step 2 is done the app already treats such scores as version 1, so this only makes that explicit.
 */
async function main(): Promise<void> {
  try {
    await connectMongo();
    const service = createAssessmentService({
      repo: assessmentRepository, legacy: settingsRepository, sessions: sessionRepository, structure: structureRepository, scores: scoreRepository, audit: logAuditPort,
    });
    const original = await service.ensureOriginal();
    say(`Version ${original.number} ("${original.name}") is in place: ${original.components.map((c) => `${c.key} /${c.max}`).join(', ')}.`);
    const pinned = await scoreRepository.pinUnpinned(original.id);
    say(`${pinned} score(s) were marked as version ${original.number}.`);
  } catch (err) {
    process.stderr.write(`Backfill failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  } finally {
    await disconnectMongo();
  }
}

void main();
