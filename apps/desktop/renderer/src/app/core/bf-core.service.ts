import { Injectable, inject } from '@angular/core';
import type { IpcChannel, IpcRequest, IpcResponse, PipelineEvent } from '@babelforge/contracts';
import { BfApiService } from '../bf-api.service';
import { BfFailure, CoreService, type EditorSegment, type NewProject } from './core.service';
import { generateSegments } from './segments';

/** Implementação de produção: cada chamada vira um canal IPC do contrato (`window.bf`). */
@Injectable()
export class BfCoreService extends CoreService {
  private readonly api = inject(BfApiService);

  private async call<C extends IpcChannel>(channel: C, req: IpcRequest<C>): Promise<Extract<IpcResponse<C>, { ok: true }>['value']> {
    const res = (await this.api.invoke(channel, req)) as { ok: boolean; value?: unknown; error?: ConstructorParameters<typeof BfFailure>[0] };
    if (!res.ok) throw new BfFailure(res.error!);
    return res.value as Extract<IpcResponse<C>, { ok: true }>['value'];
  }

  async scan() {
    return (await this.call('library.scan', {})).games;
  }
  addFolder(path: string) {
    return this.call('library.addManual', { path });
  }
  inspect(gameId: string) {
    return this.call('project.inspect', { gameId });
  }
  createProject(req: NewProject) {
    return this.call('project.create', req);
  }
  async startJob(projectId: string, kind: Parameters<CoreService['startJob']>[1]) {
    return (await this.call('job.start', { projectId, kind })).jobId;
  }
  async cancelJob(jobId: string) {
    return (await this.call('job.cancel', { jobId })).cancelled;
  }
  async validate(projectId: string) {
    return (await this.call('validation.list', { projectId })).issues;
  }
  buildInstaller(projectId: string, outputDir: string) {
    return this.call('installer.build', { projectId, outputDir });
  }
  /** Sem canal de segmentos no contrato ainda: fixture local até a T-035b. */
  listSegments(): Promise<EditorSegment[]> {
    return Promise.resolve(generateSegments(2400));
  }
  onPipeline(cb: (event: PipelineEvent) => void): () => void {
    return this.api.on('pipeline', (payload) => {
      // O main já valida o evento com o schema Zod; aqui só o formato mínimo (sem zod no bundle).
      if (typeof payload === 'object' && payload !== null && typeof (payload as { type?: unknown }).type === 'string') {
        cb(payload as PipelineEvent);
      }
    });
  }
}
