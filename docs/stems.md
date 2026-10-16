# Separação de stems com baixa latência

O caminho crítico era: esperar a fila, abrir outro Python, importar Torch,
carregar o HTDemucs, decodificar, separar, escrever quatro WAVs e comprimir
um ZIP no nível padrão. A primeira execução ainda pode baixar os pesos.

Agora o modelo permanece na memória do processo do worker. O padrão continua
sendo HTDemucs com quatro stems em WAV PCM 16 bits e a taxa do modelo (44,1 kHz),
mas usa `shifts=0` e `overlap=0.1`. A sobreposição menor reduz trechos repetidos;
desativar o deslocamento aleatório evita seu padding/trabalho adicional.
O padrão anterior tinha apenas um shift: isso não significa reduzir pela metade
a quantidade de inferências. Essas opções podem alterar a qualidade da separação;
para recuperar os parâmetros anteriores use shifts 1 e overlap 0.25.

O ZIP usa compressão rápida (nível 1) e é salvo em blocos. Requisições simultâneas
da mesma faixa/arquivo compartilham um job, com restrição no banco. Resultados
prontos são reaproveitados. Trocar o áudio invalida o reaproveitamento, e ZIPs
removidos podem ser reconstruídos. A interface consulta o resultado a cada segundo.

O aviso no topo mostra o nome da faixa e permanece o mesmo desde a fila até
o botão de download. IDs dos pedidos ficam salvos por usuário/sala no navegador;
ao recarregar, o app consulta o status desses IDs e recupera também pedidos ativos
próprios no servidor (`GET /api/stem-jobs/active/?room=...`). A recuperação não
faz um novo POST de separação. Se a conexão cair, o aviso tenta reconectar; o ZIP
fica disponível até o usuário fechar o aviso.

## Ativação

Execute `python manage.py migrate` e reinicie os processos web e workers.
Resultados concluídos antes da migração não têm identidade do arquivo de origem
e não são usados como cache. Pedidos antigos ainda na fila recebem essa identidade
ao iniciar, sem duplicar um pedido novo do mesmo arquivo.

Para ter os pesos carregados ANTES do clique, use:

```powershell
python manage.py stems_worker
```

Esse comando carrega o modelo e inicia Celery no mesmo processo, com pool solo e
uma separação por vez. Requer Redis, FFmpeg/FFprobe, Demucs e PyTorch instalados.
O primeiro início pode baixar os pesos; mantenha o cache de Torch em disco persistente.
Não inicie mais workers do que a memória da máquina comporta.

Em produção, defina `SARAU_STEMS_QUEUE=stems` tanto no servidor web quanto nos
workers e reinicie todos. Use `python manage.py stems_worker` para essa fila e
`celery -A sarau_project worker -Q celery -l info` para metadados/waveforms.
Assim um upload não fica na frente de stems. Por compatibilidade, sem a variável,
ambas as tarefas continuam na fila `celery`.

`SARAU_STEMS_DEVICE=auto` seleciona CUDA quando o PyTorch a disponibiliza, senão
CPU. Para exigir GPU use `SARAU_STEMS_DEVICE=cuda`; falha claramente se indisponível.
A máquina precisa de GPU NVIDIA compatível e PyTorch com suporte a CUDA.
Um pacote PyTorch `+cpu` não acelera pela GPU, mesmo que haja uma placa instalada.
Ter worker remoto com GPU requer acesso ao mesmo banco, broker e arquivos de mídia.

## Ajustes e medição

| Variável | Padrão | Uso |
| --- | --- | --- |
| `SARAU_STEMS_MODEL` | `htdemucs` | Modelo com vocals/drums/bass/other |
| `SARAU_STEMS_DEVICE` | `auto` | `cpu`, `cuda` ou `cuda:0` |
| `SARAU_STEMS_CPU_THREADS` | até 4 | Medir no hardware; excesso de threads pode competir por CPU |
| `SARAU_STEMS_SHIFTS` | `0` | Mais shifts aumentam o trabalho |
| `SARAU_STEMS_OVERLAP` | `0.1` | Sobreposição de trechos, entre 0 e menor que 1 |
| `SARAU_STEMS_TIMEOUT` | `1800` | Limite em segundos, verificado entre trechos; prefork também tem limite rígido |
| `SARAU_STEMS_ZIP_LEVEL` | `1` | `0` desativa compressão (ZIP maior); 1–9 comprimem |

Os logs `stems` registram dispositivo, espera em fila, carregamento, decodificação,
inferência, exportação e ZIP. Compare a mesma música com worker frio e quente,
registrando a duração do áudio e hardware. O teste de cache deve reutilizar a mesma
faixa; para medir inferência novamente use outro upload. Não há promessa de um
tempo fixo: duração da faixa, carga, CPU/GPU e download do ZIP contam.

Não se mudou para um provedor externo nem se envia áudio a terceiros.

Referência: [Demucs — opções de desempenho](https://github.com/facebookresearch/demucs#separating-tracks).
