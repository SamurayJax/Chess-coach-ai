# Antrenman biçimi

Antrenman ekranı üç dosyayla çalışır. Asistan **antrenman setini** yazar, site okur. Site **sonuç günlüğünü** yazar, asistan okur. Yerel sunucu ikisini kayıt klasöründe tutar ve tahtanın yanındaki sohbeti asistana iletir.

| Dosya | Kim yazar | İçerik |
| --- | --- | --- |
| `<kayıt klasörü>/antrenman.json` | Asistan | Bu dönemin bulmacaları, açılış dersleri ve analiz maçları |
| `<kayıt klasörü>/sonuclar.jsonl` | Site (yerel sunucu üzerinden) | Her satırda bir olay: deneme, sonuç, not, maç |
| `.chess-coach/config.json` | Kurulum | Kullanıcı adı, kayıt klasörü, isteğe bağlı sohbet komutu |

Kayıt klasörü [koçluk kaydıyla](kayit-formati.md) aynıdır. Hepsi kişisel veridir ve Git'e girmez. Kurmaca örnek: [ornek-antrenman.json](ornek-antrenman.json).

## Yerel sunucu

```sh
python scripts/coach-server.py
```

`dist/` klasörünü `http://127.0.0.1:8765` adresinde sunar ve aşağıdaki uçları açar. Yalnızca bu bilgisayardan erişilir. `--port` kapıyı, `--open` tarayıcıyı açmayı seçer. Sunucu olmadan (düz dosya sunumu) site yine çalışır: seti `antrenman.json` ya da `demo-antrenman.json` dosyasından okur, olayları tarayıcıda saklar ve sohbet kapalı kalır.

| Uç | İş |
| --- | --- |
| `GET /api/state` | `{"ok":true,"username":…,"training":<antrenman.json ya da null>,"events":[…],"chat":{"enabled":bool,"label":…}}`. Set geçersizse `training` `null` olur ve `trainingError` nedeni söyler. Kurulum dosyası bozuksa `setupError` gelir. Sonuç günlüğü okunamazsa `events` boş gelir, `ok` true kalır ve `eventsError` nedeni söyler. |
| `POST /api/events` | Gövde tek olay ya da en çok 200 olaylık dizi. Sunucu hepsini doğrular, biri geçersizse hiçbirini yazmaz. `receivedAt` ekler, bilinmeyen alanları atar. `{"ok":true,"saved":n,"skipped":m}`, `skipped` kimliği zaten günlükte olan olay sayısıdır. Günlük yazılamazsa (kilitli ya da erişilemeyen dosya) 503 döner, site olayları bekletip yeniden dener. |
| `POST /api/chat` | Gövde `{"message":…,"context":{…},"history":[…]}`. Sohbet komutunu çalıştırır. `{"ok":true,"text":…}` ya da `{"ok":false,"error":…}`. Sohbet kapalıysa 503, önceki cevap bekleniyorsa 429, komut başarısızsa 502. |

Tüm gövdeler UTF-8 JSON'dur ve en çok 256 KB olabilir. Her hata `{"ok":false,"error":"…"}` biçiminde döner. Sunucu `Host` ve `Origin` başlıklarını denetler, başka bir siteden gelen isteği reddeder.

## Antrenman seti · `antrenman.json`

```json
{
  "version": 1,
  "username": "ornek_oyuncu",
  "createdAt": "2026-01-13",
  "title": "2. hafta · Üstünlüğü koru",
  "note": "Önce tekrarları, sonra İtalyan dersini çalış.",
  "level": { "rating": 1180, "source": "chess.com-api" },
  "items": []
}
```

`version` her zaman `1`. `username` rapordaki kullanıcıyla aynı olmalı, yoksa site seti yok sayar. `title` zorunlu, `note` isteğe bağlı. `level.rating` analiz maçlarında rakibin seviyesini belirler. `source` değeri `chess.com-api`, `kullanici` ya da `karma` olur. `level` yoksa site rapordaki puanı kullanır.

`createdAt` isteğe bağlıdır. Metin sınırları: `title` 120, `theme` 80, `prompt` 300, `explanation` ve `note` 2000, ders adımı `comment` 1000 karakter. `level.rating` 100–3500 arasıdır. FEN'de her iki tarafın tam bir şahı olmalıdır.

`items` en çok 200 öğe içerir. Her öğenin `id` değeri sette benzersizdir ve `[a-zA-Z0-9_.:-]{1,80}` biçimindedir. Aynı konumu sonraki sette yeniden verirken **aynı `id` değerini koru**, tekrar aralığı ve notlar `id` üzerinden izlenir. Her öğede `type`, `title` zorunlu, `theme` isteğe bağlıdır. Hamleler UCI biçimindedir (`e2e4`, `e7e8q`). FEN alanları altı bölümlü tam FEN'dir.

### `type: "puzzle"`

| Alan | Biçim |
| --- | --- |
| `fen` | Zorunlu. Sıra kullanıcıda olan konum |
| `source` | İsteğe bağlı `{ "gameId": …, "ply": … }`, rapordaki maça bağlar |
| `prompt` | İsteğe bağlı kısa yönlendirme, çözmeden önce görünür |
| `solution` | İsteğe bağlı kabul edilen ilk hamleler listesi. Yoksa motorun ilk tercihi doğru sayılır. Kullanmayacaksan alanı hiç yazma, `null` reddedilir |
| `explanation` | İsteğe bağlı açıklama, çözümden ya da çözümü açtıktan sonra görünür |

`solution` 1–20 hamle içerir. Verilirse her hamle o konumda yasal olmalı ve asistan bunu motorla doğrulamış olmalı.

### `type: "lesson"` · açılış dersi

| Alan | Biçim |
| --- | --- |
| `color` | Zorunlu, kullanıcının rengi: `white` ya da `black` |
| `opening` | İsteğe bağlı ad, örneğin `İtalyan Açılışı · Kızarmış Ciğer` |
| `startFen` | İsteğe bağlı başlangıç konumu. Yoksa standart başlangıç. Kullanmayacaksan alanı hiç yazma, `null` reddedilir |
| `line` | Zorunlu, 1–60 adım. Her adım `{ "move": "e2e4", "comment": "…", "accept": ["d2d4"] }` |
| `then` | `stop` (varsayılan) ya da `engine`. `engine` ise senaryo bitince rakip insan gibi oynayan motor olur (aşağıdaki `human` modeli; seviye setin `level.rating` değerinden, yoksa rapordaki güncel puandan, o da yoksa 1200) |
| `continueMoves` | `then: "engine"` için kullanıcının oynayacağı hamle sayısı, 1–40, varsayılan 8 |
| `explanation` | İsteğe bağlı kapanış açıklaması |

`line` iki tarafın hamlelerini sırayla içerir ve `startFen` konumundan itibaren yasal olmalıdır. Rakibin adımlarını site oynar: kullanıcının hamlesinden sonra rakip bekleme süresi kadar bekler, sonra taş kareden kareye kayar (bkz. [Rakibin temposu](#rakibin-temposu)). Ders rakiple başlıyorsa ilk hamle kısa bir aralıkla gelir. Kullanıcının adımlarında `move` ya da `accept` listesindeki bir hamle doğru sayılır, `comment` doğru hamleden sonra görünür. `accept` en çok 10 hamle içerir. Yanlış hamle geri alınır ve deneme olarak kaydedilir. Kullanıcı `accept` içindeki bir hamleyi oynarsa doğru sayılır, ama sonraki adımların yasal kalması için tahta ana `move` ile devam eder.

### `type: "sparring"` · analiz maçı

| Alan | Biçim |
| --- | --- |
| `color` | Zorunlu, kullanıcının rengi |
| `startFen` | İsteğe bağlı başlangıç konumu. Kullanmayacaksan alanı hiç yazma, `null` reddedilir |
| `opening` | İsteğe bağlı zorunlu açılış hamleleri listesi, en çok 40. İki taraf da bu sırayı oynar |
| `opponent` | İsteğe bağlı rakip modeli: `human` (varsayılan) ya da `planted`. Kullanmayacaksan alanı hiç yazma, `null` reddedilir |
| `rating` | İsteğe bağlı, bu maç için rakip seviyesi (400–2800). Yoksa `level.rating` |
| `mistakes` | İsteğe bağlı, yalnızca `opponent: "planted"` ile kullanılır: `{ "every": 6, "minLoss": 150, "maxLoss": 450 }` |
| `maxMoves` | İsteğe bağlı, kullanıcının en çok oynayacağı hamle sayısı, 10–200, varsayılan 60 |

Rakip motordur. `opponent` nasıl oynayacağını seçer:

- **`human` · insan gibi oynayan motor (varsayılan).** Her hamlede önce hamlenin niteliği puana göre çekilir: en iyi, iyi (yarım piyondan az kayıp), dikkatsizlik (yaklaşık 0,5–1,2 piyon), hata (1,2–3 piyon) ya da büyük hata (3 piyondan fazla). Sonra bu aralıktaki bir aday oynanır. Hatalar belli bir sıraya göre değil, ara sıra gelir ve ortalama güç seviyeye yakın kalır. `mistakes` bu modelde kullanılmaz. Normal analiz maçı için bunu seç.
- **`planted` · bilerek hata yapan motor.** Seviyesi düşürülmüş motor oynar ve her `mistakes.every` rakip hamlesinde bir bilerek hata arar. `minLoss` ve `maxLoss` hatanın piyonun yüzde biri cinsinden büyüklüğünü sınırlar. `every` 1–50, kayıp sınırları 0–3000 arasıdır. `mistakes` yoksa site seviyeden türetir. Hataların sık ve tahmin edilebilir geldiği kısa ceza dersleri için seç.

İki modelde de site yalnızca net bir cezası olan hatayı kaydeder ve kullanıcının cezalandırıp cezalandırmadığını maç sonunda gösterir. Net ceza: kullanıcının en iyi cevabı mat ediyor ya da değişimler bittikten sonra en az iki piyonluk malzeme kazanıyor. `human` modelde en az 1,5 piyon kaybettiren ve bu testi geçen her rakip hamlesi kaydedilir.

`opening` hamlelerini site iki taraf için de kendisi oynar, yaklaşık 1,2 saniye arayla, tahta kullanıcıya açılıştan sonra geçer. Maç mat, pat, beraberlik kuralları, `maxMoves` sınırı ya da **Maçı bitir** ile sona erer. Hamle sınırı `draw`, **Maçı bitir** `abandoned` olarak kaydedilir. Analiz maçları **Bugün tekrar** listesine girmez.

#### Rakibin seviyesi

Seviye sırayla öğenin `rating` değerinden, setin `level.rating` değerinden, rapordaki güncel puandan alınır, hiçbiri yoksa 1200 olur. Maçın başında site rakibi düz bir cümleyle söyler, örneğin "Rakip: insan gibi oynayan motor · yaklaşık 1100 puan".

**`human` modeli.** Her rakip hamlesinde tarayıcıdaki Stockfish 19 Lite tam güçte, en iyi 10 hamleyi değerlendirir. Daha kötü bir hamle gerektiğinde diğer yasal hamleler ayrıca puanlanır. Toplam düşünme hamle başına en çok yaklaşık 2,5 saniyedir. Sonra nitelik sınıfı puana göre çekilir. Seviye yükseldikçe en iyi ve iyi hamlelerin payı artar, hata ve büyük hata azalır. Bunun üstüne birkaç insan alışkanlığı eklenir:

- Açık hamleler çoğu zaman bulunur: az önce alınan taşı geri almak, karşılıksız duran bir taşı almak, kaybetmeyen tek hamle. Bulma olasılığı puanla artar (800'de yaklaşık %48, 1900'de %91). Tek yasal hamle her zaman oynanır.
- Tek hamlede mat, puanla artan bir olasılıkla görülür (800'de yaklaşık %48, 1900'de %90).
- Hatalar insanların yaptığı türe yakındır: taşı alınacak yerde bırakmak, rakibin tehdidini ya da basit bir taktiği kaçırmak. Hata ve büyük hata yalnızca kullanıcının bulabileceği net bir cezası varsa oynanır, yoksa hamle dikkatsizliğe ya da iyi bir hamleye döner.
- Açılıştan sonraki ilk üç hamle daha sakindir. Büyük hatadan hemen sonraki hamlede yeni bir büyük hata olasılığı düşer. Rakip açıkça kazanıyorsa daha dikkatli oynar ve oyunu bitirir, amaçsızca taş gezdirmez, terk etmez.

Ölçülen değerler (tarayıcıdaki motorla aynı Stockfish yapısı; rakip aynı seviyede kendisiyle oynadı; her hamleyi ayrı bir tam güçlü Stockfish, derinlik 12, değerlendirdi; değerlendirmeler ±10 piyonla sınırlı; puan başına 1800 hamle, 7 Aralık 2026 ölçümü `kalibrasyon/c9-*.json`):

| Puan | Hedef ortalama kayıp | Ölçülen ortalama kayıp | En iyi / iyi / dikkatsizlik / hata / büyük hata | 40 hamlede büyük hata (3+ piyon) | 40 hamlede kaydedilen hata | Düşünme (ortanca / en uzun) |
| --- | --- | --- | --- | --- | --- | --- |
| 800 | 1,30 | 1,31 | %43 / %5 / %24 / %10 / %19 | 5,4 | 10,2 | 0,1 / 1,3 sn |
| 1100 | 0,95 | 0,77 | %51 / %7 / %21 / %8 / %13 | 3,0 | 7,4 | 0,1 / 1,0 sn |
| 1500 | 0,63 | 0,56 | %58 / %8 / %19 / %7 / %8 | 1,9 | 5,4 | 0,1 / 1,0 sn |
| 1900 | 0,40 | 0,40 | %66 / %18 / %9 / %3 / %3 | 1,1 | 2,2 | 0,1 / 1,0 sn |

Ölçüm gürültüsü büyüktür: aynı ayarla bir önceki turda 1100 için 0,94 ölçüldü. Kendisiyle oynanan maçlarda hamleler birbirine bağlı olduğundan 1800 hamlede bile sapma yaklaşık ±%15'tir. 800 ve 1900 hedefte, 1100 ve 1500 hedefin biraz altında, yani rakip bu seviyelerde biraz güçlü kalabilir.

Kayıplar piyon cinsindendir. 1500 ve 1900 hedefleri aşağıdaki değerlerin arasından çıkarıldı. Sınıf payları oynanan hamlenin sınıfıdır: çekilen sınıfta uygun aday ya da net ceza yoksa hamle daha iyi bir sınıfa döner, bu yüzden hata payı çekilme olasılığından düşüktür. Düşünme süreleri Node'da aynı WASM motorla ölçüldü, tarayıcıda biraz farklı olabilir; ekranda görünen süreyi zaten bekleme ayarı belirler.

Hedefler, çevrimiçi hızlı oyun için kamuya açık kaba ortalama kayıp değerleridir (800 ≈ 1,3, 1100 ≈ 0,95, 1400 ≈ 0,7, 1700 ≈ 0,5, 2000 ≈ 0,35 piyon) ve onlar da tahmindir. Bu model, bu motorla ölçülerek ayarlanmış bir yaklaşıktır, insan maçlarıyla doğrulanmış bir puan değildir. Gerçek maçlardan sonra yeniden ayarlanması gerekir: kullanıcı rakibi rahat yeniyorsa seviyeyi yükselt, sürekli kaybediyorsa düşür.

**`planted` modeli.** Tarayıcıdaki Stockfish 19 Lite, `UCI_Elo` ile 1320–3190 arasını ve `Skill Level` 0–20 ayarını destekler.

- **1320 ve üstü.** `UCI_Elo` puana ayarlanır, derinlik 5–14 arasında puanla artar, hamle başına süre 700 ms ile sınırlanır.
- **1320 altı.** Motor bu aralığı Elo ile veremediği için `Skill Level` 0–3, derinlik 1–4 ve 400 ms sınır kullanılır. Bu yaklaşık bir zayıflatmadır, gerçek bir 1100 oyuncusunun birebir karşılığı değildir.

`mistakes` verilmediğinde kullanılan değerler:

| Puan | `every` | `minLoss` | `maxLoss` |
| --- | --- | --- | --- |
| 800 altı | 3 | 200 | 700 |
| 800–999 | 4 | 200 | 700 |
| 1000–1199 | 4 | 150 | 500 |
| 1200–1399 | 6 | 150 | 500 |
| 1400–1599 | 6 | 150 | 400 |
| 1600–1799 | 8 | 150 | 400 |
| 1800–1999 | 8 | 150 | 300 |
| 2000 ve üstü | 10 | 150 | 300 |

Hata sırası geldiğinde site tam güçte, 10 aday hamleyle arama yapar. Kayıp aralığına düşen en çok dört adayı dener ve net cezası olanı seçer. Uygun aday yoksa rakip normal oynar ve bir sonraki hamlesinde yeniden dener, bu yüzden bazı maçlarda hata daha seyrek gelir.

**Cezalandırma.** Kullanıcı motorun gösterdiği cevabı oynarsa ya da hamlesinden sonra hatanın verdiği avantajın en az yarısını korursa hata **cezalandırıldı** sayılır. Kullanıcının kendi hatası, hamlesinden önceki ve sonraki değerlendirme arasında en az 1,5 piyonluk düşüştür.

### Rakibin temposu

Rakip hamlesini hemen oynamaz. Kullanıcının hamlesi tahtaya düştüğü andan itibaren **rakip bekleme süresi** kadar bekler, sonra taş kareden kareye kayarak gelir. Motorun düşünme süresi beklemeye dahildir: rakip beklemeden önce oynamaz, beklemenin üstüne ayrıca da beklemez. Bekleme sırasında "Rakip düşünüyor…" yazısı ve geri sayım görünür. **Beklemeden oyna** düğmesi hamleyi hazır olur olmaz oynatır. Bu sırada ve taş kayarken tahta hamle kabul etmez, ama sağ tıkla kare işaretleme ve ok çizme çalışır.

Bu tempo bulmacadaki yanlış hamleye verilen cevapta, dersteki rakip adımlarında ve motorla devam bölümünde, analiz maçındaki her motor hamlesinde geçerlidir. Analiz maçının zorunlu açılış hamleleri yaklaşık 1,2 saniye arayla oynanır. Yanlış hamle (ve bulmacada rakibin cevabı) kısa bir süre tahtada kalır, sonra geri kayar. Çözümden sonraki hat adım adım ilerletildiğinde taşlar da kayar.

Bekleme süresi antrenman ekranında **Rakip bekleme süresi** seçimiyle değişir: Yok, 2, 5 (varsayılan) ya da 8 saniye. Yeni değer rakibin bir sonraki hamlesinden itibaren geçerlidir. Bu ayar ve taşların kayma süresi (varsayılan 800 ms, sistemde "hareketi azalt" açıksa en çok 200 ms) yalnızca bu tarayıcıda saklanır (`localStorage`, `chess-coach-settings` anahtarı). Antrenman setinin, sonuç günlüğünün ya da kaydın parçası değildir; asistan bu ayarları yazmaz.

## Sonuç günlüğü · `sonuclar.jsonl`

Her satır bir JSON nesnesidir. Dosya yalnızca sona eklenir, eski satırlar değişmez. Ortak alanlar:

| Alan | Biçim |
| --- | --- |
| `v` | Her zaman `1` |
| `id` | Olayın benzersiz kimliği, site üretir. Aynı `id` ikinci kez yazılmaz |
| `at` | Olayın tarayıcıdaki ISO 8601 zamanı |
| `receivedAt` | Sunucunun eklediği zaman |
| `type` | `attempt`, `result`, `note` ya da `game` |
| `itemId` | Setteki öğenin `id` değeri. Rapordan üretilen otomatik bulmacada `oto:<gameId>:<ply>` |
| `mode` | `puzzle`, `lesson` ya da `sparring` |

### `attempt` · tek hamle denemesi

Zorunlu: `fen` (hamleden önceki tam FEN), `played`, `correct` (bool), `try` (1'den başlayan deneme sırası). İsteğe bağlı ya da `null`: `playedSan`, `best`, `bestSan`, `loss` (piyonun yüzde biri). Mat değerlendirmesi ±3000 sayılır, bu yüzden kaçan bir matta `loss` 2500 dolayında olabilir.

### `result` · öğenin o oturumdaki sonucu

Zorunlu: `solved` (bool), `tries` (toplam deneme), `revealed` (çözüm açıldı mı). İsteğe bağlı: `seconds`, `review` (bu bir tekrar mıydı), `theme`.

Kullanılan her ipucu `tries` değerini bir artırır, yani ipucuyla çözülen öğe ilk denemede çözülmüş sayılmaz. Analiz maçında `solved` maçın kazanıldığını gösterir.

Tekrar aralığı bu olaylardan türetilir. İlk denemede ve çözüm açılmadan çözülen öğe bir sonraki aralığa geçer: 3, 7, 14, 30 gün. Diğer her sonuç öğeyi ertesi güne alır ve aralığı başa döndürür. Gün, olayın `at` zamanının yerel takvim günüdür.

**Bugün tekrar** sayısı yalnızca güncel setteki öğeleri ve güncel rapordaki maçlardan üretilen otomatik bulmacaları sayar. Setten ya da rapordan çıkmış ama vadesi gelmiş öğeleri `coach-record.py results` ayrıca "Setten çıkmış ama vadesi gelmiş" başlığıyla listeler (`--json` çıktısında `dueRemoved`).

Otomatik bulmacalar rapordaki bütün maçlardaki hatalardan üretilir: önce mağlubiyetler, sonra beraberlikler, sonra galibiyetler. Rapordan üretilen otomatik bulmacada `oto:<gameId>:<ply>` içindeki `ply`, rapordaki `featured.ply` gibi 1'den başlayan yarım hamle numarasıdır.

### `note` · kullanıcının kendi notu

Zorunlu `text` (en çok 2000 karakter) ve `reason`, isteğe bağlı `fen`. `reason` değerleri: `mistake` (hatadan sonra), `review-failed` (tekrar çözülemedi, eski not gösterildi ve yenisi yazıldı) ya da `free`.

### `game` · analiz maçı özeti

Zorunlu `color`, `outcome` (`win`, `loss`, `draw`, `abandoned`) ve `moves` (UCI listesi). İsteğe bağlı `rating`, `opponent` (maçta kullanılan rakip modeli: `human` ya da `planted`, başka değer reddedilir; bu alandan önceki kayıtlarda yoktur ve o maçlar `planted` modeliyle oynanmıştır), `startFen`, `planted` (rakibin net cezası olan hataları: `planted` modelde bilerek kurulanlar, `human` modelde en az 1,5 piyon kaybettirenler; `{ "ply", "move", "loss", "punished" }`) ve `userMistakes` (kullanıcının hataları: `{ "ply", "played", "best", "loss" }`).

## Sohbet

`.chess-coach/config.json` içindeki `chatCommand` bir komut ve argüman listesidir, örneğin `["claude", "-p", "--model", "opus"]`. Sunucu her mesajda bu komutu kabuk kullanmadan çalıştırır ve standart girdiye tek bir metin yazar: `.agents/skills/chess-sohbet/SKILL.md` talimatı, ardından `message`, `context` ve `history` alanlarını içeren JSON. Komutun standart çıktısı cevaptır. `chatCommand` yoksa sohbet kapalıdır. `chatTimeout` saniye cinsinden bekleme sınırıdır, varsayılan 90, pozitif bir sayı olmalı, sunucu 5–300 arasına çeker. `chat --off`, `--preset` ve `--command` bozuk sohbet ayarını da temizler. Komutu elle yazmak yerine `python scripts/coach-record.py chat --preset claude`, `--preset codex` ya da `--off` kullanabilirsin.

`context` sitenin eklediği konum bilgisidir: `fen`, `mode`, `itemId`, `title`, `moves` (o ana kadar oynanan SAN hamleleri), `lastAttempt` ve `engine` (motorun satırları: `{ "rank", "scoreCp" ya da "mate", "pv" }`). `engine` satırları hamle sırası kimdeyse onun açısındandır ve bulmacanın asıl konumuna aittir. Tahta o an başka bir konumu gösteriyorsa site `startFen` alanını da ekler. `history` son en çok 12 mesajdır: `{ "role": "user" | "coach", "text" }`.

Sohbet komutu yalnızca cevap yazar. Planı, seti ve kaydı `Chess` oturumu günceller.
