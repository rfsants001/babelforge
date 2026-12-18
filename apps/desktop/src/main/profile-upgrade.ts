import { app, dialog, shell } from 'electron';
import { toBfError } from '@babelforge/core';
import { profileUpgrade, saveRecoveryCopy } from '@babelforge/runtime';

// The renderer and its preferences are not available until after the store opens.
const label = (pt: string, en: string) => app.getLocale().startsWith('pt') ? pt : en;

export async function offerProfileUpgrade(pick: (title: string) => Promise<string | null>) {
  const profile = app.getPath('userData');
  const upgrade = await profileUpgrade(profile);
  if (!upgrade) return true;
  const { response } = await dialog.showMessageBox({
    type: 'question', title: 'Babelforge', defaultId: 0, cancelId: 2, noLink: true,
    message: label('Atualizar o banco de dados do Babelforge?', 'Update the Babelforge database?'),
    detail: label(
      'Recomendamos salvar uma cópia em uma pasta privada. Ela inclui seus textos, histórico e caminhos locais. Jogos e credenciais ficam de fora. Se você excluir um projeto depois, a cópia continuará na pasta escolhida.',
      'We recommend saving a copy in a private folder. It includes text, history and local paths. Games and credentials are excluded. Deleting a project later will leave the copy in the selected folder.',
    ),
    buttons: [label('Salvar cópia e atualizar', 'Back up and update'), label('Atualizar sem cópia', 'Update without a copy'), label('Sair', 'Quit')],
  });
  if (response === 0) {
    const folder = await pick(label('Escolha uma pasta privada fora do perfil do Babelforge', 'Choose a private folder outside the Babelforge profile'));
    if (!folder) return false;
    await saveRecoveryCopy(profile, folder);
  }
  return response === 0 || response === 1;
}

export async function reportStartupFailure(error: unknown) {
  const code = toBfError(error, 'WORKSPACE_MISSING').code;
  const detail = code === 'STORAGE_FULL' ? label('Libere espaço e tente novamente.', 'Free up space and try again.')
    : code === 'STORAGE_BUSY' ? label('Feche as outras instâncias e tente novamente.', 'Close other instances and try again.')
    : code === 'STORAGE_DENIED' ? label('Confira a permissão da pasta escolhida.', 'Check the selected folder permissions.')
    : error instanceof Error && error.message.includes('newer Babelforge') ? label('Abra o perfil com a versão mais recente.', 'Open the profile in the latest version.')
    : label('Confira o perfil e o destino da cópia antes de tentar novamente.', 'Check your profile and backup location before trying again.');
  const { response } = await dialog.showMessageBox({
    type: 'error', title: 'Babelforge', defaultId: 0, cancelId: 0, noLink: true,
    message: label('Não foi possível abrir o perfil.', 'Could not open the profile.'),
    detail,
    buttons: [label('Sair', 'Quit'), label('Mostrar pasta do perfil', 'Show profile folder')],
  });
  if (response === 1) shell.showItemInFolder(app.getPath('userData'));
}
