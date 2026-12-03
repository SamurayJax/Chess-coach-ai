# Rapor biçimi

Arayüz, UTF-8 kodlamalı tek bir JSON dosyası okur. Kendi raporunu yerelde sakla ve arayüzden aç. `demo.json` iki kurmaca maç içerir.

## Rapor alanları

| Alan | Biçim |
| --- | --- |
| `username` | Arayüzde gösterilecek kullanıcı adı |
| `rating`, `puzzleBest` | Tam sayı veya veri yoksa `null` |
| `games` | En yeni maçtan başlayarak sıralanan ve en az bir maç içeren dizi |
| `record` | Galibiyet `W`, beraberlik `D` ve mağlubiyet `L` sayıları |
| `winning` | Motorun belirgin üstünlük gördüğü maç sayısı `games_reaching_winning_position` ve bunlardan kazanılmayanların sayısı `of_which_not_won` |
| `clock` | Büyük hata sayısı `total` ve araç tanımına göre yeterli süre varken yapılanların sayısı `with_plenty_of_time` |
| `featured` | İncelemeye değer pozisyonların dizisi |

`winning` ve `clock` sayaçları hesaplanmadıysa ilgili değerleri `null` bırak. `puzzleBest` erişilebilen taktik puanı özetidir.

## Maç alanları

Her maç `id`, `opponent`, `opening` ve `date` metinlerini içerir. Tarih `YYYY-MM-DD` biçimindedir. `link` alanı varsa herkese açık Chess.com maç bağlantısıdır. Kurmaca maç için `null` kullan. `opponentRating` ve `rating` alanları tam sayı veya `null`, `color` alanı `white` ya da `black`, `result` alanı ise `win`, `loss` ya da `draw` olur. Renk ve sonuç, rapor sahibinin bakış açısındandır.

`frames`, her yarım hamleden hemen önceki konumu ve son hamleden sonraki konumu içerir. Her kare altı öğeden oluşur.

```json
["FEN taş yerleşimi", "SAN hamlesi", "UCI hamlesi", "analiz sınıfı", 24, null]
```

- FEN alanına yalnızca taş yerleşimini, yani ilk boşluğa kadarki kısmı yaz.
- Son konumda SAN, UCI ve analiz sınıfı alanlarını `null` bırak.
- Değerlendirme ve mat sayısı beyazın bakış açısındandır. Pozitif değer beyazın lehinedir. Motor değerlendirmesi yoksa bu iki alanı `null` bırak. Mat bildirildiğinde piyonun yüzde biri cinsinden değerlendirme alanı `null` olabilir.

## İncelenecek pozisyonlar

`featured` dizisinin her öğesi mevcut bir maça bağlanan `gameId`, 1’den başlayan yarım hamle numarası `ply`, kısa `title`, önerinin SAN biçimi `best`, UCI biçimi `bestUci` ve Türkçe açıklama `note` içerir. `ply: 1` ilk beyaz hamlesinin öncesini gösterir. Önerilen hamlenin o konumda yasal olduğunu doğrula.

## Kişisel plan alanları

`focus` isteğe bağlıdır. `title` çalışma odağının başlığı, `summary` bunun rapordan gelen gerekçesidir.
`plan`, gün sırasıyla tam yedi nesne içeren isteğe bağlı bir dizidir. Her öğe `title` ve `details` metinlerini içerir.
`details` o günün uygulama adımlarını içerir. İsteğe bağlı `minutes` günün dakikasını, `resource` kullanılacak kaynağı belirtir. Bu alanlar verilmediğinde arayüz günde 20 dakikalık yerleşik planı kullanır.

`coach` isteğe bağlıdır ve [koçluk kaydından](kayit-formati.md) `coach-record.py apply` ile üretilir. Elle yazma. `planVersion`, `planDate`, `reason`, `tempo`, `targetRating`, `weeklyMinutes`, `periods` ve `updatedAt` alanlarını, varsa `note`, `estimate`, `nextStep` ve `currentRating` alanlarını içerir. Bu alan varsa **Çalışma planı** ekranında koç notu görünür ve günlük işaretler plan sürümüne göre saklanır. Rapor yenileyici `plan`, `focus` ve `coach` alanlarını korur.


## Motor ve otomatik yenileme

`game.timeControl` isteğe bağlıdır. Örneğin `"600"` 10+0, `"900+10"` 15+10 anlamına gelir.
Standart başlangıçtan farklı konumla başlayan maçlar için `game.startFen` alanına altı bölümlü tam FEN yaz. Arayüz, motoru çalıştırmadan önce oynanan UCI hamlelerini başlangıçtan tekrar oynatır ve taş dizilimini raporla karşılaştırır.
`coachUpdate` isteğe bağlıdır. `updatedAt` ISO 8601 zamanını, `text` kısa koçluk yorumunu, `provider` ise `local-baseline` ya da `configured-command` kaynağını belirtir. Bu alan varsa yorum **Genel bakış** ekranında görünür.
