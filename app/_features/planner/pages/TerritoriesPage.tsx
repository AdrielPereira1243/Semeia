"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ImagePlus, LoaderCircle, Mail, Map, Maximize, Plus, Save, Trash2, Users, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/lib/supabase/client";
import type { Json, Tables } from "@/lib/supabase/database.types";
import { drawMapStrokes, TerritoryMapEditor, type EditableMapPhoto, type MapStroke } from "@/app/_features/planner/components/TerritoryMapEditor";

type Territory = Pick<Tables<"territories">, "id" | "name" | "notes" | "updated_at">;
type Member = Pick<Tables<"territory_members">, "email" | "display_name" | "is_admin" | "user_id">;

const STORAGE_BUCKET = "territory-maps";
const TERRITORIES_INVITE_URL = "https://report-service-app.vercel.app/territories";
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const ACCEPTED_IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

function TerritoryMapPreview({
  photo,
  territoryName,
  className,
  zoom = 1,
}: {
  photo: EditableMapPhoto;
  territoryName: string;
  className?: string;
  zoom?: number;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const strokes = useMemo(
    () => Array.isArray(photo.strokes) ? photo.strokes as unknown as MapStroke[] : [],
    [photo.strokes],
  );

  useEffect(() => {
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) return;

    const draw = () => {
      const bounds = frame.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !imageSize.width || !imageSize.height) return;
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(bounds.width * ratio);
      const pixelHeight = Math.round(bounds.height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, bounds.width, bounds.height);

      // Match object-contain's centered image rectangle so each stored point stays
      // over the same place on the original map in both the thumbnail and viewer.
      const imageRatio = imageSize.width / imageSize.height;
      const frameRatio = bounds.width / bounds.height;
      const drawWidth = imageRatio > frameRatio ? bounds.width : bounds.height * imageRatio;
      const drawHeight = imageRatio > frameRatio ? bounds.width / imageRatio : bounds.height;
      const offsetX = (bounds.width - drawWidth) / 2;
      const offsetY = (bounds.height - drawHeight) / 2;
      context.save();
      context.translate(offsetX, offsetY);
      drawMapStrokes(context, strokes, drawWidth, drawHeight);
      context.restore();
    };

    const observer = new ResizeObserver(draw);
    observer.observe(frame);
    draw();
    return () => observer.disconnect();
  }, [imageSize, strokes]);

  return (
    <div
      ref={frameRef}
      className={`relative aspect-[4/3] overflow-hidden bg-muted ${className ?? ""}`}
      style={{ width: `min(calc(100% * ${zoom}), calc(64vh * 1.333333 * ${zoom}))` }}
    >
      <Image
        alt={`Mapa do território ${territoryName}, foto ${photo.slot}`}
        className="object-contain"
        fill
        onLoad={(event) => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        ref={imageRef}
        sizes="(max-width: 640px) 100vw, 70vw"
        src={photo.signedUrl}
        unoptimized
      />
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 size-full" aria-hidden="true" />
    </div>
  );
}

export function TerritoriesPage() {
  const [supabase] = useState(() => createClient());
  const [territories, setTerritories] = useState<Territory[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [selected, setSelected] = useState("");
  const selectedRef = useRef("");
  const [photos, setPhotos] = useState<Record<string, EditableMapPhoto[]>>({});
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingPhotos, setLoadingPhotos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busySlot, setBusySlot] = useState<number | null>(null);
  const [removingPhoto, setRemovingPhoto] = useState<string | null>(null);
  const [savingPhoto, setSavingPhoto] = useState<string | null>(null);
  const [activePhoto, setActivePhoto] = useState<EditableMapPhoto | null>(null);
  const [viewingPhoto, setViewingPhoto] = useState<EditableMapPhoto | null>(null);
  const [viewerZoom, setViewerZoom] = useState(1);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const current = territories.find((item) => item.id === selected);
  const currentPhotos = current ? photos[current.id] ?? [] : [];
  const photoDialogOpen = Boolean(activePhoto || viewingPhoto);

  const load = useCallback(async () => {
    setLoading(true);
    const [{ data: auth }, { data: memberRows, error: memberError }, { data: rows, error }] = await Promise.all([
      supabase.auth.getUser(),
      supabase.from("territory_members").select("email,display_name,is_admin,user_id").order("email"),
      supabase.from("territories").select("id,name,notes,updated_at").order("name"),
    ]);
    if (memberError || error) {
      setAllowed(null);
      setNotice({ kind: "error", text: "Não foi possível carregar os territórios. Confira sua conexão e o acesso do grupo." });
      setLoading(false);
      return;
    }

    const list = (rows ?? []) as Territory[];
    const group = (memberRows ?? []) as Member[];
    const next = list.find((item) => item.id === selectedRef.current) ?? list[0];
    selectedRef.current = next?.id ?? "";
    setTerritories(list);
    setMembers(group);
    setAllowed(group.length > 0);
    setIsAdmin(group.some((member) => member.is_admin && member.email === auth.user?.email?.toLowerCase()));
    setSelected(next?.id ?? "");
    setName(next?.name ?? "");
    setNotes(next?.notes ?? "");
    setLoading(false);
  }, [supabase]);

  const loadPhotos = useCallback(async (territoryId: string) => {
    const { data, error } = await supabase
      .from("territory_photos")
      .select("*")
      .eq("territory_id", territoryId)
      .order("slot");
    if (error) throw new Error("Não foi possível carregar as fotos deste território.");

    const signedPhotos = await Promise.all((data ?? []).map(async (photo) => {
      const { data: signed, error: signedError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(photo.object_path, 60 * 60);
      if (signedError || !signed) throw new Error("Não foi possível abrir uma foto do mapa. Tente recarregar a página.");
      return { ...photo, signedUrl: signed.signedUrl } satisfies EditableMapPhoto;
    }));
    setPhotos((currentPhotosByTerritory) => ({ ...currentPhotosByTerritory, [territoryId]: signedPhotos }));
  }, [supabase]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!photoDialogOpen) return;
    const root = document.documentElement;
    const body = document.body;
    const rootOverflow = root.style.overflow;
    const bodyOverflow = body.style.overflow;
    const scrollY = window.scrollY;
    root.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      root.style.overflow = rootOverflow;
      body.style.overflow = bodyOverflow;
      window.scrollTo(0, scrollY);
    };
  }, [photoDialogOpen]);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setLoadingPhotos(true);
    void loadPhotos(selected)
      .catch((error: unknown) => {
        if (active) setNotice({ kind: "error", text: error instanceof Error ? error.message : "Não foi possível carregar as fotos do mapa." });
      })
      .finally(() => { if (active) setLoadingPhotos(false); });
    return () => { active = false; };
  }, [loadPhotos, selected]);

  function selectTerritory(territory: Territory) {
    selectedRef.current = territory.id;
    setSelected(territory.id);
    setName(territory.name);
    setNotes(territory.notes);
    setNotice(null);
  }

  async function createTerritory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) {
      setNotice({ kind: "error", text: "Sua sessão expirou. Entre novamente para criar um território." });
      setBusy(false);
      return;
    }
    const newTerritoryName = name.trim();
    const { data, error } = await supabase
      .from("territories")
      .insert({ name: newTerritoryName, created_by: auth.user.id })
      .select("id")
      .single();
    if (error) {
      setNotice({ kind: "error", text: "Não foi possível criar o território. Confira se o nome já está sendo usado e tente novamente." });
    } else {
      setName("");
      await load();
      if (data) {
        selectedRef.current = data.id;
        setSelected(data.id);
        setName(newTerritoryName);
        setNotes("");
      }
      setNotice({ kind: "success", text: "Território criado para todo o grupo." });
    }
    setBusy(false);
  }

  async function saveNotes() {
    if (!current) return;
    setBusy(true);
    setNotice(null);
    const { error } = await supabase
      .from("territories")
      .update({ name: name.trim(), notes })
      .eq("id", current.id);
    if (error) {
      setNotice({ kind: "error", text: "Não foi possível salvar as alterações. Confira sua conexão e tente novamente." });
    } else {
      setNotice({ kind: "success", text: "Alterações salvas para todo o grupo." });
      await load();
    }
    setBusy(false);
  }

  async function uploadPhoto(slot: number, event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !current) return;
    if (!ACCEPTED_IMAGE_TYPES[file.type]) {
      setNotice({ kind: "error", text: "Escolha uma imagem JPEG, PNG ou WebP." });
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setNotice({ kind: "error", text: "A imagem ultrapassa o limite de 15 MiB." });
      return;
    }

    setBusySlot(slot);
    setNotice(null);
    try {
      const { data: auth } = await supabase.auth.getUser();
      if (!auth.user) {
        setNotice({ kind: "error", text: "Sua sessão expirou. Entre novamente antes de enviar uma foto." });
        return;
      }

      const extension = ACCEPTED_IMAGE_TYPES[file.type];
      if (!extension) {
        setNotice({ kind: "error", text: "O formato desta imagem não é aceito." });
        return;
      }
      const objectPath = `${current.id}/${slot}-${crypto.randomUUID()}.${extension}`;
      const { data: row, error: rowError } = await supabase
        .from("territory_photos")
        .insert({
          territory_id: current.id,
          slot,
          object_path: objectPath,
          created_by: auth.user.id,
          strokes: [] as Json,
        })
        .select("id")
        .single();
      if (rowError || !row) {
        setNotice({ kind: "error", text: "Não foi possível reservar este espaço para a imagem. Recarregue o território e tente novamente." });
        return;
      }

      const { error: uploadError } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(objectPath, file, { cacheControl: "3600", contentType: file.type, upsert: false });
      if (uploadError) {
        const { error: cleanupError } = await supabase.from("territory_photos").delete().eq("id", row.id);
        setNotice({
          kind: "error",
          text: cleanupError
            ? "O envio falhou e não foi possível limpar a reserva da imagem. Recarregue a página ou peça ajuda a um administrador."
            : "Não foi possível enviar a imagem. Confira sua conexão e o acesso do grupo, e tente novamente.",
        });
        return;
      }

      await loadPhotos(current.id);
      setNotice({ kind: "success", text: `Foto ${slot} enviada e compartilhada com o grupo.` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Não foi possível concluir o envio. Confira sua conexão e tente novamente." });
    } finally {
      setBusySlot(null);
    }
  }

  async function removePhoto(photo: EditableMapPhoto) {
    if (!window.confirm(`Remover a foto ${photo.slot} e todas as marcações dela?`)) return;
    setRemovingPhoto(photo.id);
    setNotice(null);
    try {
      const { error: storageError } = await supabase.storage.from(STORAGE_BUCKET).remove([photo.object_path]);
      if (storageError) {
        setNotice({ kind: "error", text: "Não foi possível remover o arquivo do mapa. Confira sua conexão e tente novamente." });
        return;
      }
      const { error: rowError } = await supabase.from("territory_photos").delete().eq("id", photo.id);
      if (rowError) {
        setNotice({ kind: "error", text: "O arquivo foi removido, mas o registro da foto não. Recarregue o território e tente novamente." });
        return;
      }
      if (current) await loadPhotos(current.id);
      setNotice({ kind: "success", text: `Foto ${photo.slot} removida para todo o grupo.` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "A foto foi removida. Recarregue o território." });
    } finally {
      setRemovingPhoto(null);
    }
  }

  async function savePhotoStrokes(photo: EditableMapPhoto, strokes: MapStroke[]) {
    setSavingPhoto(photo.id);
    try {
      const { error } = await supabase
        .from("territory_photos")
        .update({ strokes: strokes as unknown as Json })
        .eq("id", photo.id);
      if (error) throw new Error("Não foi possível salvar as marcações. Confira sua conexão e tente novamente.");
      setPhotos((currentPhotosByTerritory) => ({
        ...currentPhotosByTerritory,
        [photo.territory_id]: (currentPhotosByTerritory[photo.territory_id] ?? []).map((item) =>
          item.id === photo.id ? { ...item, strokes: strokes as unknown as Json } : item,
        ),
      }));
      setNotice({ kind: "success", text: `Marcações da foto ${photo.slot} salvas para todo o grupo.` });
      setActivePhoto(null);
    } catch {
      throw new Error("Não foi possível salvar as marcações. Confira sua conexão e tente novamente.");
    } finally {
      setSavingPhoto(null);
    }
  }

  async function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    const { data: auth } = await supabase.auth.getUser();
    if (!auth.user) {
      setNotice({ kind: "error", text: "Sua sessão expirou. Entre novamente para gerenciar o grupo." });
      setBusy(false);
      return;
    }
    const { error } = await supabase.from("territory_members").insert({
      email: email.trim().toLowerCase(),
      invited_by: auth.user.id,
    });
    if (error) {
      setNotice({ kind: "error", text: "Não foi possível adicionar essa pessoa. Confira o e-mail ou se ela já faz parte do grupo." });
    } else {
      setEmail("");
      setNotice({ kind: "success", text: "Acesso liberado. Para avisar a pessoa, use Preparar e-mail na lista e envie a mensagem no seu aplicativo de e-mail." });
      await load();
    }
    setBusy(false);
  }

  function prepareInviteEmail(memberEmail: string) {
    const subject = "Acesso aos Territórios do Semeia";
    const body = `Olá! Seu acesso aos Territórios do Semeia foi liberado.\n\nAbra ${TERRITORIES_INVITE_URL} e entre com ${memberEmail}. Se ainda não tiver conta, crie uma usando esse mesmo e-mail.\n\nAté logo!`;
    window.location.href = `mailto:${encodeURIComponent(memberEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  async function removeMember(member: Member) {
    if (!window.confirm(`Remover ${member.email} do grupo de territórios?`)) return;
    setNotice(null);
    const { error } = await supabase.from("territory_members").delete().eq("email", member.email);
    if (error) {
      setNotice({ kind: "error", text: "Não foi possível remover essa pessoa do grupo. Tente novamente." });
    } else {
      setNotice({ kind: "success", text: "Acesso removido." });
      await load();
    }
  }

  if (loading) return <p className="text-sm text-muted-foreground">Carregando territórios...</p>;
  if (allowed === false) return <Card className="p-6"><h1 className="text-xl font-semibold">Acesso restrito</h1><p className="mt-2 text-sm text-muted-foreground">Esta conta ainda não faz parte do grupo de territórios. Peça a um administrador para adicionar seu e-mail.</p></Card>;
  if (allowed === null) return <Card className="p-6"><h1 className="text-xl font-semibold">Não foi possível verificar o acesso</h1><p className="mt-2 text-sm text-muted-foreground">{notice?.text ?? "Recarregue a página ou tente novamente mais tarde."}</p></Card>;

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-3xl font-extrabold">Controle de territórios</h1>
        <p className="mt-1 text-sm text-muted-foreground">Um espaço compartilhado: todo o grupo cuida de todos os bairros.</p>
      </div>

      {notice && <p className={`rounded-xl border px-4 py-3 text-sm ${notice.kind === "error" ? "border-destructive/40 bg-destructive/10 text-destructive" : "bg-card"}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>}

      <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Map className="size-4" />Bairros</CardTitle></CardHeader>
          <CardContent className="grid gap-3">
            <form onSubmit={(event) => void createTerritory(event)} className="grid gap-2">
              <Label htmlFor="new-territory">Criar território</Label>
              <Input id="new-territory" value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Jardim Primavera" required minLength={2} />
              <Button disabled={busy} className="gap-2"><Plus />Criar pasta</Button>
            </form>
            <div className="grid gap-1 border-t pt-3">
              {territories.map((territory) => (
                <button key={territory.id} onClick={() => selectTerritory(territory)} className={`rounded-lg px-3 py-2 text-left text-sm ${selected === territory.id ? "bg-accent font-semibold" : "hover:bg-muted"}`}>
                  {territory.name}
                </button>
              ))}
              {territories.length === 0 && <p className="text-sm text-muted-foreground">Ainda não há territórios.</p>}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>{current?.name ?? "Novo território"}</CardTitle></CardHeader>
          <CardContent className="grid gap-5">
            {current ? (
              <>
                <div className="grid gap-2"><Label htmlFor="territory-name">Nome do bairro</Label><Input id="territory-name" value={name} onChange={(event) => setName(event.target.value)} /></div>
                <div className="grid gap-2"><Label htmlFor="territory-notes">Anotações do grupo</Label><Textarea id="territory-notes" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Informações úteis sobre este território..." className="min-h-24" /></div>
                <p className="text-xs text-muted-foreground">As alterações são compartilhadas com todos os membros.</p>
                <Button onClick={() => void saveNotes()} disabled={busy} className="w-fit gap-2"><Save />Salvar alterações</Button>

                <section className="grid gap-3 border-t pt-5" aria-labelledby="territory-maps-title">
                  <div>
                    <h2 id="territory-maps-title" className="font-semibold">Fotos do mapa</h2>
                    <p className="mt-1 text-sm text-muted-foreground">Envie até duas imagens por bairro. JPEG, PNG ou WebP, até 15 MiB por imagem.</p>
                  </div>
                  {loadingPhotos && <p className="text-sm text-muted-foreground">Carregando fotos...</p>}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {[1, 2].map((slot) => {
                      const photo = currentPhotos.find((item) => item.slot === slot);
                      return (
                        <Card key={slot} className="overflow-hidden rounded-2xl shadow-none">
                          <div className="flex items-center justify-between border-b px-4 py-3">
                            <h3 className="text-sm font-semibold">Foto {slot}</h3>
                            {photo && <span className="text-xs text-muted-foreground">Compartilhada</span>}
                          </div>
                          {photo ? (
                            <>
                              <div className="relative block w-full overflow-hidden">
                                <TerritoryMapPreview photo={photo} territoryName={current.name} />
                              </div>
                              <CardContent className="flex justify-between gap-2 p-3">
                                <div className="flex flex-wrap gap-2">
                                  <Button type="button" variant="outline" size="sm" onClick={() => { setViewerZoom(1); setViewingPhoto(photo); }} aria-label={`Visualizar foto ${slot} com as marcações`}>Visualizar</Button>
                                  <Button type="button" variant="outline" size="sm" onClick={() => setActivePhoto(photo)}>Editar marcações</Button>
                                </div>
                                <Button type="button" variant="ghost" size="icon" aria-label={`Remover foto ${slot}`} disabled={removingPhoto === photo.id} onClick={() => void removePhoto(photo)}>
                                  {removingPhoto === photo.id ? <LoaderCircle className="animate-spin" /> : <Trash2 />}
                                </Button>
                              </CardContent>
                            </>
                          ) : (
                            <CardContent className="grid min-h-48 place-items-center p-4">
                              <label className={`flex min-h-36 w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-muted/20 px-4 text-center transition hover:bg-muted/50 ${busySlot === slot ? "pointer-events-none opacity-60" : ""}`}>
                                {busySlot === slot ? <LoaderCircle className="size-6 animate-spin text-muted-foreground" /> : <ImagePlus className="size-6 text-muted-foreground" />}
                                <span className="text-sm font-medium">{busySlot === slot ? "Enviando imagem…" : "Selecionar imagem"}</span>
                                <span className="text-xs text-muted-foreground">JPEG, PNG ou WebP · até 15 MiB</span>
                                <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={busySlot !== null} onChange={(event) => void uploadPhoto(slot, event)} />
                              </label>
                            </CardContent>
                          )}
                        </Card>
                      );
                    })}
                  </div>
                </section>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Crie ou selecione um bairro para editar as anotações e adicionar fotos do mapa.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {isAdmin && <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Users className="size-4" />Acesso do grupo</CardTitle></CardHeader>
        <CardContent className="grid gap-4">
          <p className="text-sm text-muted-foreground">Todos os membros podem editar todos os territórios, fotos e marcações. Somente você, como administrador, pode adicionar ou remover pessoas. Adicionar libera o acesso, mas não envia e-mail automaticamente.</p>
          <form onSubmit={(event) => void addMember(event)} className="flex flex-col gap-2 sm:flex-row">
            <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="pessoa@email.com" required />
            <Button disabled={busy} className="gap-2"><Plus />Adicionar</Button>
          </form>
          <ul className="grid gap-2">
            {members.map((member) => (
              <li key={member.email} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                <span className="min-w-0 break-all">{member.display_name || member.email}<span className="ml-2 text-xs text-muted-foreground">{member.display_name ? member.email : "Acesso liberado pelo e-mail"}</span></span>
                {!member.is_admin && <div className="flex items-center gap-1">
                  <Button type="button" variant="outline" size="sm" onClick={() => prepareInviteEmail(member.email)}><Mail />Preparar e-mail</Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remover ${member.email}`} onClick={() => void removeMember(member)}><X /></Button>
                </div>}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>}

      {activePhoto && current && <TerritoryMapEditor
        key={activePhoto.id}
        photo={activePhoto}
        territoryName={current.name}
        saving={savingPhoto === activePhoto.id}
        onClose={() => setActivePhoto(null)}
        onSave={(strokes) => savePhotoStrokes(activePhoto, strokes)}
      />}

      {viewingPhoto && current && <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-slate-950/75 p-3 backdrop-blur-sm sm:p-6" role="presentation">
        <section aria-labelledby="map-viewer-title" aria-modal="true" className="mx-auto my-2 grid w-full max-w-5xl gap-4 rounded-3xl border border-border bg-background p-4 shadow-2xl sm:my-6 sm:p-6" role="dialog">
          <header className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">{current.name} · Foto {viewingPhoto.slot}</p>
              <h2 id="map-viewer-title" className="mt-1 text-xl font-bold">Visualizar mapa</h2>
              <p className="mt-1 text-sm text-muted-foreground">As marcações salvas aparecem sobre a imagem original.</p>
            </div>
            <Button type="button" variant="ghost" size="icon" onClick={() => setViewingPhoto(null)} aria-label="Fechar visualização"><X /></Button>
          </header>
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted-foreground">Zoom da foto</span>
            <Button type="button" size="icon" variant="outline" onClick={() => setViewerZoom((value) => Math.max(1, Number((value - 0.25).toFixed(2))))} disabled={viewerZoom <= 1} aria-label="Reduzir zoom">
              <ZoomOut />
            </Button>
            <span className="min-w-12 text-center text-sm tabular-nums" aria-live="polite">{Math.round(viewerZoom * 100)}%</span>
            <Button type="button" size="icon" variant="outline" onClick={() => setViewerZoom((value) => Math.min(4, Number((value + 0.25).toFixed(2))))} disabled={viewerZoom >= 4} aria-label="Aumentar zoom">
              <ZoomIn />
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setViewerZoom(1)} disabled={viewerZoom === 1} className="gap-2">
              <Maximize /> Ajustar
            </Button>
          </div>
          <div className="max-h-[68vh] overflow-auto overscroll-contain rounded-2xl bg-slate-950 p-2 sm:p-4">
            <div className="min-w-full">
              <TerritoryMapPreview photo={viewingPhoto} territoryName={current.name} className="mx-auto" zoom={viewerZoom} />
            </div>
          </div>
          <footer className="flex justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setViewingPhoto(null)}>Fechar</Button>
            <Button type="button" onClick={() => { setActivePhoto(viewingPhoto); setViewingPhoto(null); }}>Editar marcações</Button>
          </footer>
        </section>
      </div>}
    </div>
  );
}
