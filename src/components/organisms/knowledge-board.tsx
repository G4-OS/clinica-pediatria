'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { BookOpen, FileUp, MessageSquareText, RefreshCw, Rocket, Trash2 } from 'lucide-react';
import { api, del, post } from '@/lib/client';
import { useNotices } from '@/stores/workspace';
import { Badge } from '../atoms/badge';
import { Button } from '../atoms/button';
import { Input } from '../atoms/input';

type Cenario = {
  id: string;
  titulo: string;
  status: string;
  no_core: boolean;
  status_no_core: string | null;
  atualizado: boolean;
};
type Documento = {
  origem: string;
  titulo: string;
  trechos: number;
  ingerido_em: string;
  da_clinica: boolean;
};
type Resposta = {
  resposta: string | null;
  encontrou: boolean;
  aviso: string | null;
  trechos: { titulo: string; similaridade: number; usado: boolean; texto: string }[];
};

const ago = (v: string) => formatDistanceToNow(new Date(v), { addSuffix: true, locale: ptBR });
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('Não consegui ler o arquivo.'));
    r.readAsDataURL(file);
  });

/**
 * Implantação no Desk Core: leva os cenários da clínica ao motor de IA e mantém a base de
 * conhecimento (documentos e PDFs que a IA consulta), com uma pergunta de teste.
 */
export function KnowledgeBoard() {
  const add = useNotices((s) => s.add);
  const [cenarios, setCenarios] = useState<Cenario[] | null>(null),
    [docs, setDocs] = useState<Documento[] | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState<'' | 'deploy' | 'ingest' | 'ask'>(''),
    [titulo, setTitulo] = useState(''),
    [texto, setTexto] = useState(''),
    [arquivo, setArquivo] = useState<File | null>(null),
    [pergunta, setPergunta] = useState(''),
    [resposta, setResposta] = useState<Resposta | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [c, k] = await Promise.all([
        api<{ cenarios: Cenario[] }>('desk-core/cenarios'),
        api<{ documentos: Documento[] }>('desk-core/conhecimento'),
      ]);
      setCenarios(c.cenarios);
      setDocs(k.documentos);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function implantar() {
    setBusy('deploy');
    try {
      const r = await post<{ implantados: number; erros: { titulo: string; erro: string }[] }>(
        'desk-core/cenarios',
        {},
      );
      add(
        `${r.implantados} cenário(s) implantado(s) no Desk Core` +
          (r.erros.length ? `; ${r.erros.length} com erro: ${r.erros[0].erro}` : '.'),
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    setBusy('ingest');
    setError('');
    try {
      const pdf = arquivo ? await toBase64(arquivo) : undefined;
      const r = await post<{ trechos?: number }>('desk-core/conhecimento', {
        titulo: titulo || arquivo?.name.replace(/\.pdf$/i, '') || '',
        ...(pdf ? { pdf_base64: pdf } : { texto }),
      });
      add(`“${titulo || arquivo?.name}” implantado na base` + (r.trechos ? ` (${r.trechos} trechos).` : '.'));
      setTitulo('');
      setTexto('');
      setArquivo(null);
      if (fileRef.current) fileRef.current.value = '';
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function remover(d: Documento) {
    if (!confirm(`Remover “${d.titulo}” da base de conhecimento? A IA deixa de consultar na hora.`))
      return;
    try {
      await del('desk-core/conhecimento?' + new URLSearchParams({ origem: d.origem }));
      add('Documento removido da base.');
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function perguntar(e: FormEvent) {
    e.preventDefault();
    setBusy('ask');
    setResposta(null);
    try {
      setResposta(await post<Resposta>('desk-core/conhecimento/perguntar', { pergunta }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const pendentes = cenarios?.filter((c) => !c.atualizado).length ?? 0;

  return (
    <section className="scenario-board kb-board">
      <div className="scenario-head">
        <div>
          <h2>Implantação no Desk Core</h2>
          <p className="muted">
            O que a IA do WhatsApp usa de verdade: os cenários da clínica e a base de conhecimento
            (protocolos, especialidades, convênios, orientações). Tudo fica no motor de IA da G4.
          </p>
        </div>
        <Button variant="secondary" onClick={() => void load()}>
          <RefreshCw size={16} />
          Atualizar
        </Button>
      </div>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}

      <div className="kb-grid">
        <div className="card kb-card">
          <div className="actions between">
            <h3>
              <Rocket size={18} /> Cenários
            </h3>
            {cenarios && (
              <Badge
                value={pendentes ? 'PENDING' : 'APPROVED'}
                label={pendentes ? `${pendentes} para implantar` : 'Tudo implantado'}
              />
            )}
          </div>
          <p className="muted">
            Os cenários da biblioteca abaixo vão para o Desk Core. Publicados entram no atendimento;
            rascunhos ficam lá guardados.
          </p>
          <ul className="kb-list">
            {cenarios?.slice(0, 8).map((c) => (
              <li key={c.id}>
                <span>{c.titulo}</span>
                <Badge
                  value={!c.no_core ? 'PENDING' : c.atualizado ? 'APPROVED' : 'RETURNED'}
                  label={
                    !c.no_core
                      ? 'Fora do Core'
                      : c.atualizado
                        ? c.status === 'PUBLISHED'
                          ? 'No ar'
                          : 'Rascunho no Core'
                        : 'Desatualizado'
                  }
                />
              </li>
            ))}
            {cenarios && cenarios.length > 8 && (
              <li className="muted">e mais {cenarios.length - 8} cenário(s)</li>
            )}
            {cenarios?.length === 0 && <li className="muted">Nenhum cenário na biblioteca.</li>}
            {!cenarios && !error && <li className="muted">Consultando o Desk Core…</li>}
          </ul>
          <Button disabled={busy === 'deploy' || !cenarios?.length} onClick={() => void implantar()}>
            <Rocket size={16} />
            {busy === 'deploy' ? 'Implantando…' : 'Implantar cenários'}
          </Button>
        </div>

        <div className="card kb-card">
          <div className="actions between">
            <h3>
              <BookOpen size={18} /> Base de conhecimento
            </h3>
            {docs && <Badge value="CONFIRMED" label={`${docs.length} documento(s)`} />}
          </div>
          <ul className="kb-list">
            {docs?.map((d) => (
              <li key={d.origem}>
                <span>
                  {d.titulo}
                  <small className="muted">
                    {' '}
                    · {d.trechos} trechos · {ago(d.ingerido_em)}
                  </small>
                </span>
                <Button variant="ghost" aria-label={`Remover ${d.titulo}`} onClick={() => void remover(d)}>
                  <Trash2 size={15} />
                </Button>
              </li>
            ))}
            {docs?.length === 0 && <li className="muted">A base ainda está vazia.</li>}
          </ul>
          <form className="kb-form" onSubmit={enviar}>
            <Input
              placeholder="Título (ex.: Protocolo de avaliação de TEA)"
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
            />
            <textarea
              className="input"
              rows={4}
              placeholder="Cole o texto aqui, ou envie um PDF abaixo"
              value={texto}
              disabled={!!arquivo}
              onChange={(e) => setTexto(e.target.value)}
            />
            <div className="actions between wrap">
              <label className="button secondary kb-file">
                <FileUp size={16} />
                {arquivo ? arquivo.name : 'Escolher PDF'}
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf"
                  hidden
                  onChange={(e) => setArquivo(e.target.files?.[0] ?? null)}
                />
              </label>
              <Button
                type="submit"
                disabled={busy === 'ingest' || (!texto.trim() && !arquivo) || (!titulo.trim() && !arquivo)}
              >
                {busy === 'ingest' ? 'Implantando… (organizando o documento)' : 'Implantar na base'}
              </Button>
            </div>
          </form>
        </div>
      </div>

      <div className="card kb-card kb-ask">
        <h3>
          <MessageSquareText size={18} /> Testar a base
        </h3>
        <p className="muted">
          Pergunte como uma família perguntaria. A resposta usa só os documentos da base, e você vê
          de quais trechos ela veio.
        </p>
        <form className="actions" onSubmit={perguntar}>
          <Input
            placeholder="Ex.: Vocês atendem crianças com TEA pelo convênio?"
            value={pergunta}
            onChange={(e) => setPergunta(e.target.value)}
          />
          <Button type="submit" disabled={busy === 'ask' || pergunta.trim().length < 3}>
            {busy === 'ask' ? 'Consultando…' : 'Perguntar'}
          </Button>
        </form>
        {resposta && (
          <div className="kb-answer">
            <p>{resposta.resposta || resposta.aviso || 'A base não tem informação sobre isso.'}</p>
            {resposta.trechos.length > 0 && (
              <ul className="kb-list">
                {resposta.trechos.map((t, i) => (
                  <li key={i}>
                    <span>
                      {t.titulo}
                      <small className="muted"> · {Math.round(t.similaridade * 100)}% parecido</small>
                    </span>
                    <Badge value={t.usado ? 'APPROVED' : 'neutral'} label={t.usado ? 'Usado' : 'Consultado'} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
