# Koçluk kaydı biçimi

Koçluk kaydı profilini, tarihli puan ölçümlerini, plan sürümlerini ve seansları tek bir yerel JSON dosyasında tutar. Asistan uygulama koduna dokunmadan bu dosyayı düzenler, arayüz planı buradan alır. Kurmaca bir örnek için [ornek-kayit.json](ornek-kayit.json) dosyasına bak.

## Dosyalar

| Dosya | İçerik |
| --- | --- |
| `.chess-coach/config.json` | Chess.com kullanıcı adı (`username`) ve kayıt klasörü (`recordDir`). Git'e girmez. |
| `<kayıt klasörü>/satranc-kaydi.json` | Kaydın kendisi. Düzenlenen tek dosya budur. |
| `<kayıt klasörü>/satranc-ozeti.md` | Kayıttan üretilen okunabilir özet. Her `apply` ile yeniden yazılır, elle düzenleme. |

Kayıt klasörünü kurulumda sen seçersin. Varsayılan `.chess-coach/kayit` klasörüdür. Bir Obsidian vault'undaki proje klasörünü de seçebilirsin, o zaman özet notu vault'ta görünür. Klasörü sonradan değiştirmek için iki dosyayı yeni yere taşı ve `config.json` içindeki `recordDir` değerini güncelle. Windows yolunu JSON içinde `C:/Klasör/Alt` ya da `C:\\Klasör\\Alt` biçiminde yaz. Kayıt klasörünü `.chess-coach/` içinde ya da repo dışında tut.

Aynı klasörde antrenman seti ve sonuç günlüğü de durur. Bunlar için [antrenman biçimine](antrenman-formati.md) bak.

## Komutlar

```sh
python scripts/coach-record.py init --username KULLANICI_ADI --record-dir "KAYIT/KLASÖRÜ"
```

Kurulum dosyasını ve boş kaydı oluşturur. Seçilen klasörde aynı kullanıcıya ait geçerli bir kayıt varsa onu korur.

```sh
python scripts/coach-record.py status
```

Aşamayı, son puanı, güncel planı, son seansı ve sonraki adımı gösterir. `--json` aynı bilgiyi JSON olarak verir. Aşamalar `kurulum-yok`, `profil`, `plan` ve `devam`.

```sh
python scripts/coach-record.py rating
```

Güncel puanları Chess.com'un açık API'sinden alır ve temposu, son puanlı maçın tarihiyle kaydeder. `--tempo rapid` tek tempoyu alır. API yanıt vermezse `--tempo rapid --manual 1234` kullanıcının söylediği puanı bugünün tarihiyle kaydeder.

```sh
python scripts/coach-record.py apply
```

Kaydı doğrular, özeti yazar ve güncel planı `dist/data.json` raporuna `plan`, `focus` ve `coach` alanları olarak ekler. Rapor yoksa yalnızca özeti yazar. `check` yalnızca doğrular.

## Kayıt alanları

| Alan | Biçim |
| --- | --- |
| `version` | Her zaman `1` |
| `username` | Chess.com kullanıcı adı |
| `createdAt` | Kaydın açıldığı tarih |
| `profile` | Profil soruları yanıtlanana kadar `null`, sonra aşağıdaki nesne |
| `ratings` | Tarihli puan ölçümleri |
| `plans` | Plan sürümleri, en eskiden en yeniye. Sondaki güncel plandır |
| `sessions` | Tarihli seans kayıtları |
| `nextStep` | Bir sonraki somut adım veya `null` |

Tarihler `YYYY-MM-DD` biçimindedir.

### `profile`

`tempo` zorunludur ve `rapid`, `blitz`, `bullet` ya da `daily` olur. `weeklyMinutes` kullanıcının doğruladığı haftalık toplam dakika, `confirmedAt` doğrulama tarihidir. `targetRating` o tempodaki hedef puan veya `null` olur. `targetNote`, `history`, `study`, `purpose` ve `schedule` isteğe bağlı kısa metinlerdir. `resources` plana katılacak kaynakların listesidir. İsteğe bağlı alanlar hiç yazılmayabilir veya `null` olabilir.

### `ratings`

Her ölçüm `date`, `tempo`, `rating` ve `source` içerir. `source` değeri `chess.com-api` ya da `kullanici` olur. API ölçümünde tarih, o tempodaki son puanlı maçın tarihidir.

### `plans`

Her plan `version`, `date`, `reason`, `focus` ve `week` içerir. `version` 1'den başlar ve her yeni planda bir artar. Eski planlar silinmez, yenisi sona eklenir. `reason` planın neden yazıldığını veya değiştiğini söyler. `focus` nesnesi `title` ve `summary` içerir.

`week` tam yedi gün içerir. Her gün `title`, `details` ve `minutes` içerir, `resource` isteğe bağlıdır. Çalışılmayan gün için `minutes` 0 olur. Güncel planın haftalık toplamı `profile.weeklyMinutes` değerini aşamaz.

`periods` isteğe bağlı dönem listesidir. Her dönem `name`, `from`, `to`, `goal` ve sonraki döneme geçişi belirleyen ölçülebilir `criterion` içerir. `note` arayüzde görünen koçluk metni, `estimate` hedefe ulaşma süresi için koşullu aralıktır.

### `sessions`

Her seans `date` ve `summary` içerir. `done`, `themes` ve `mistakes` isteğe bağlı metin listeleridir: tamamlananlar, işlenen temalar ve maçlarda tekrar eden hatalar.

## Gizlilik

Kayıt, özet ve kurulum dosyası kişisel veridir ve çalışma ortamında kalır. Repoya yalnızca bu belge ve kurmaca örnek eklenir.
