# Mimari ve güncelleme rehberi

```mermaid
flowchart LR
    C[Chess.com maç arşivi] --> A[Asistan ve yerel Stockfish]
    A --> R[Yerel JSON raporu]
    R --> G[Tarayıcıdaki arayüz]
    D[Kurmaca demo] --> G
    G --> E[Seçili konum için isteğe bağlı tarayıcı motoru]
```

- **Rapor üretimi.** Kullanıcı adına ait tamamlanmış maçlar Chess.com Published-Data API’den alınır. Kullanıcının seçtiği asistan, motor çıktısına dayanarak örnek hamleleri ve çalışma planını [JSON biçiminde](rapor-formati.md) hazırlar.
- **Arayüz.** `dist/` dizinindeki HTML, CSS ve JavaScript kurmaca demoyu veya kullanıcının seçtiği raporu gösterir. İçe aktarılan dosya tarayıcıda okunur. İşaretlenen çalışma günleri aynı tarayıcıda saklanır.
- **Koçluk kaydı.** `scripts/coach-record.py` profil, tarihli puan, plan sürümleri ve seansları kullanıcının seçtiği yerel klasörde tutar ve güncel planı rapora yazar. Asistan `Chess` mesajında `.agents/skills/chess/SKILL.md` adımlarını izler. [Kayıt biçimi](kayit-formati.md)
- **Antrenman.** `dist/trainer/` oynanabilir tahtayı, bulmacayı, açılış dersini, analiz maçını, notları ve tekrar sırasını içerir. `scripts/coach-server.py` arayüzü yalnızca `127.0.0.1` üzerinde sunar, sonuçları kayıt klasöründeki günlüğe yazar ve tahta yanı sohbeti kullanıcının seçtiği asistan komutuna iletir. Asistan antrenman setini dosya olarak yazar, site okur. [Antrenman biçimi](antrenman-formati.md)
- **İsteğe bağlı konum analizi.** Stockfish 19 Lite, arşivde seçilen konumu tarayıcıdaki ayrı iş parçacığında değerlendirir ve bulmaca çözümlerini üretir. Maç grubunu topluca analiz etmek için `scripts/refresh-report.py` yerel Stockfish ve SQLite önbelleğini kullanır. İsteğe bağlı zamanlama [yenileme rehberinde](otomasyon.md) anlatılır.

## Hangi şeyi güncellemek istiyorsun?

| Güncelleme | İzlenecek yol |
| --- | --- |
| Yeni maçlar ve çalışma planı | [Asistan promptunu](../README.md#asistana-verilecek-prompt) tekrar çalıştır ve yeni JSON raporunu arayüzde aç. Önceki raporunu saklamak için ayrı dosya adı kullan. |
| Kendi fork’undaki arayüz | GitHub’da fork’un **Sync fork** seçeneğini kullan. Kendi değişikliklerinle çakışma varsa güncellemeyi bir dalda birleştirip yerelde dene. |
| Tasarım veya ekranlar | `dist/index.html`, `dist/style.css`, `dist/app.js` ve `dist/trainer/` üzerinden ilerle. Yerel sunucuyu aç, demoyu tekrar yükle ve değişen akışı doğrula. |
| Rapor biçimi veya motor | Örneği ve [rapor sözleşmesini](rapor-formati.md) beraber güncelle. Eski raporları, motor çıktısının beyaz açısından işaretini ve motorun yüklenemediği durumda maç gezintisini kontrol et. |

Kaynak repoda kurmaca demo ve test verileri kullan. Kişisel raporları ve anahtarları kendi ortamında tut.

## GitHub’da bulunabilirlik

GitHub Hakkında alanı için önerilen konu etiketleri: `chess`, `chesscom`, `chess-analysis`, `stockfish`, `chess-training`, `ai-coach` ve `webassembly`.
