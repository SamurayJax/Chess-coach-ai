# Koçluk dosyası (`coach.json`)

Kişisel profil, dönemler, haftalık plan ve ilerleme kaydı tek bir yerel JSON dosyasında durur. Asistan uygulama koduna dokunmadan bu dosyayı düzenleyerek planı ve arayüzdeki koçluk metnini değiştirir. Dosya git’e girmez.

## Nerede durur?

Kurulumda kullanıcı konumu seçer: varsayılan yerel klasör veya bir Obsidian vault’ındaki proje alanı. Yol `.chess-coach/config.json` içinde saklanır.

```sh
python scripts/coach-file.py init --path "/TAM/YOL/coach.json" --username KULLANICI_ADI
python scripts/coach-file.py validate      # şemayı ve zaman bütçesini denetler
python scripts/coach-file.py sync          # arayüzün okuduğu dist/coach.json kopyasını günceller
python scripts/coach-file.py merge-progress satranc-ilerleme-2026-12-14.json
```

Arayüz açılışta `dist/coach.json` dosyasını okur. **Rapor yükle** düğmesiyle bir `coach.json` seçmek de olur. Arayüz `schema: 1` alanından dosyanın koçluk dosyası olduğunu anlar. Kullanıcı adı açık raporla eşleşmezse dosya kullanılmaz.

## Alanlar

| Alan | İçerik |
| --- | --- |
| `schema` | Her zaman `1` |
| `username` | Chess.com kullanıcı adı, raporla aynı |
| `updatedAt` | Son düzenleme tarihi, `YYYY-AA-GG` |
| `profile.history` | Oyun geçmişi (ilk soru grubu) |
| `profile.goal`, `profile.priority` | Amaç metni ve öncelik: `keyif`, `arkadaşlar`, `turnuva`, `ciddi` |
| `profile.timeControl`, `profile.targetRating` | Hedef tempo ve hedef Elo |
| `profile.ratings[]` | `date`, `timeControl`, `rating`, `source` ile tarihli puan ölçümleri |
| `profile.budget` | Onaylanan zaman: `daysPerWeek`, `minutesPerDay`, `notes` |
| `profile.resources[]` | Plana katılan kaynaklar: `type` (tahta, kitap, video, kurs, defter, site), `name`, `use` |
| `profile.storage` | Seçilen kayıt konumu ve izin verilen dosyalar |
| `estimate` | Hedef süresi tahmini: `text`, `range`, `basis`, `updatedAt`. Koşullu ve gerekçeli olmalı. |
| `periods[]` | Dönemler: `id`, `title`, `start`, `end`, `goal`, `exitCriteria[]`, `themes[]`, `status` (`planned`, `active`, `done`) |
| `week.start` | Haftanın ilk günü |
| `week.focus` | Genel bakıştaki kart: `title`, `summary` |
| `week.days[]` | 1–7 gün. Her gün `title`, `minutes`, `goal`, `resource` ve işaretlenebilir `tasks[]` |
| `themes[]` | Tema ölçümleri: `name`, `attempted`, `solved`, `gameRepeats`, `lastSeen` |
| `log[]` | Tarihli kayıt: `date`, `type` (`plan`, `session`, `rating`, `game`, `note`), `text`, isteğe bağlı `reason` |
| `nextStep` | Bir sonraki oturumda açılacak adım |

Tam örnek: [`templates/coach.example.json`](../templates/coach.example.json).

## Düzenleme kuralları

- Planı değiştirirken eski `log` kayıtlarını silme. Yeni bir `plan` kaydı ekle ve `reason` alanına gerekçeyi yaz.
- Haftalık toplam dakika, `profile.budget` ile onaylanan süreyi aşmamalı. `validate` bunu denetler.
- Dönem tarihlerini yalnızca yeni plana geçerken ve gerekçesini log’a yazarak değiştir.
- Puanları, maç sonuçlarını ve tahminleri ayrı alanlarda tut. Tahmin bir aralık ve dayanak içermeli.
- Arayüzdeki tikler tarayıcıda saklanır. **İlerlemeyi dışa aktar** bir JSON indirir, `merge-progress` bunu log’a ekler.
