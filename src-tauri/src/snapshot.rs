//! A picture of the window's contents, as each platform's webview draws it. Nothing else on the screen is captured,
//! so no screen-recording permission is needed.

use std::io::Cursor;
use std::time::Duration;

use image::{imageops::FilterType, DynamicImage, ImageFormat};
use tauri::WebviewWindow;
use tokio::sync::oneshot;

type Png = Result<Vec<u8>, String>;

/// The window's contents as a PNG.
pub async fn capture(window: &WebviewWindow) -> Png {
    let (tx, rx) = oneshot::channel();
    window.with_webview(move |webview| platform::capture(webview, tx)).map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(png)) => png,
        Ok(Err(_)) => Err("The window could not be captured".into()),
        Err(_) => Err("Capturing the window took too long".into()),
    }
}

/// `png` scaled down to at most `max` pixels wide.
pub fn shrink(png: Vec<u8>, max: u32) -> Png {
    let img: DynamicImage = image::load_from_memory_with_format(&png, ImageFormat::Png).map_err(|e| e.to_string())?;
    if img.width() <= max {
        return Ok(png);
    }
    let mut out = Cursor::new(Vec::new());
    img.resize(max, u32::MAX, FilterType::Triangle).write_to(&mut out, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use webkit2gtk::{gio::Cancellable, SnapshotOptions, SnapshotRegion, WebViewExt};

    pub fn capture(webview: tauri::webview::PlatformWebview, tx: oneshot::Sender<Png>) {
        webview.inner().snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&Cancellable>, move |res| {
            let png = res.map_err(|e| e.to_string()).and_then(|surface| {
                let mut out = Vec::new();
                surface.write_to_png(&mut out).map_err(|e| e.to_string())?;
                Ok(out)
            });
            let _ = tx.send(png);
        });
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use block2::RcBlock;
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError};
    use objc2_web_kit::WKWebView;
    use std::cell::Cell;

    pub fn capture(webview: tauri::webview::PlatformWebview, tx: oneshot::Sender<Png>) {
        let tx = Cell::new(Some(tx));
        let done = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            // SAFETY: WebKit passes either a valid image or a valid error, alive for the duration of the call
            let png = match unsafe { image.as_ref() } {
                Some(image) => to_png(image).ok_or_else(|| "The picture could not be encoded".to_string()),
                None => Err(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_else(|| "No picture".into())),
            };
            if let Some(tx) = tx.take() {
                let _ = tx.send(png);
            }
        });
        // SAFETY: `inner` is the window's WKWebView, and with_webview runs this on the main thread
        unsafe {
            let view = &*webview.inner().cast::<WKWebView>();
            view.takeSnapshotWithConfiguration_completionHandler(None, &done);
        }
    }

    fn to_png(image: &NSImage) -> Option<Vec<u8>> {
        let tiff = image.TIFFRepresentation()?;
        let rep = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
        // SAFETY: an empty property dictionary is valid for every file type
        let png = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }?;
        Some(png.to_vec())
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG};
    use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    pub fn capture(webview: tauri::webview::PlatformWebview, tx: oneshot::Sender<Png>) {
        // SAFETY: plain COM calls on the webview's own thread; the stream outlives the capture in the handler
        let started = unsafe {
            (|| -> windows::core::Result<()> {
                let view = webview.controller().CoreWebView2()?;
                let stream = SHCreateMemStream(None).ok_or_else(windows::core::Error::from_thread)?;
                let out = stream.clone();
                let handler = CapturePreviewCompletedHandler::create(Box::new(move |res| {
                    let png = res.and_then(|()| read_all(&out)).map_err(|e| e.to_string());
                    let _ = tx.send(png);
                    Ok(())
                }));
                view.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler)
            })()
        };
        // on failure the handler, and the sender in it, is dropped: capture() reports that
        if let Err(err) = started {
            eprintln!("Could not capture the window: {err}");
        }
    }

    unsafe fn read_all(stream: &IStream) -> windows::core::Result<Vec<u8>> {
        let mut stat = Default::default();
        stream.Stat(&mut stat, STATFLAG_NONAME)?;
        let mut data = vec![0u8; stat.cbSize as usize];
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut read = 0;
        stream.Read(data.as_mut_ptr().cast(), data.len() as u32, Some(&mut read)).ok()?;
        data.truncate(read as usize);
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wide_pictures_are_scaled_down() {
        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(400, 100).write_to(&mut png, ImageFormat::Png).unwrap();
        let png = png.into_inner();
        assert_eq!(shrink(png.clone(), 400).unwrap(), png);
        let small = image::load_from_memory(&shrink(png, 200).unwrap()).unwrap();
        assert_eq!((small.width(), small.height()), (200, 50));
    }
}
