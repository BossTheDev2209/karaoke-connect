//! Which graphics cards the PC has, and the order the vocal model is tried on them. The first card DirectML picks by
//! itself can be a small built-in one, and a driver can reject the model, so every device gets its turn.
use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};

#[derive(Clone, Debug, PartialEq)]
pub struct Gpu { pub index: u32, pub name: String, pub vram: u64 }

/// The label of the processor, as shown to people and stored in `engine.json`.
pub const CPU_NAME: &str = "Processor (slow)";
const SAFE: &str = " (safe mode)";

/// The hardware adapters, in DXGI order. `index` is what `DirectML::with_device_id` takes, so a skipped software
/// adapter leaves a gap.
pub fn list() -> Vec<Gpu> {
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return vec![] };
    (0u32..).map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok().map(|a| (i, a))).filter_map(|(index, a)| {
        let d = unsafe { a.GetDesc1() }.ok()?;
        if d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 { return None; }
        let len = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
        Some(Gpu { index, name: String::from_utf16_lossy(&d.Description[..len]), vram: d.DedicatedVideoMemory as u64 })
    }).collect()
}

/// Where the model runs. `safe` turns off the DirectML graph fusion that some drivers get wrong.
#[derive(Clone, Debug, PartialEq)]
pub enum Device { Gpu { index: u32, safe: bool }, Cpu }

impl Device {
    /// The command line word: `gpu:1`, `gpu:1:safe` or `cpu`.
    pub fn arg(&self) -> String {
        match self { Self::Cpu => "cpu".into(), Self::Gpu { index, safe } => format!("gpu:{index}{}", if *safe { ":safe" } else { "" }) }
    }

    pub fn parse(s: &str) -> Option<Self> {
        if s == "cpu" { return Some(Self::Cpu); }
        let mut p = s.strip_prefix("gpu:")?.split(':');
        let index = p.next()?.parse().ok()?;
        let safe = match p.next() { None => false, Some("safe") => true, _ => return None };
        p.next().is_none().then_some(Self::Gpu { index, safe })
    }
}

/// Most dedicated memory first; each card normally, then in safe mode; the processor last. A device that worked before goes first.
/// `last_good` is the card's plain name and whether safe mode was on; the processor is `(CPU_NAME, false)`.
pub fn candidates(gpus: &[Gpu], last_good: Option<&(String, bool)>) -> Vec<(Device, String)> {
    let mut by_memory: Vec<&Gpu> = gpus.iter().collect();
    by_memory.sort_by_key(|g| std::cmp::Reverse(g.vram));
    let mut all: Vec<(Device, String)> = [false, true].into_iter().flat_map(|safe| {
        by_memory.iter().map(move |g| (Device::Gpu { index: g.index, safe }, if safe { format!("{}{SAFE}", g.name) } else { g.name.clone() }))
    }).collect();
    all.push((Device::Cpu, CPU_NAME.into()));
    if let Some((name, safe)) = last_good {
        let plain = |label: &str| label.strip_suffix(SAFE).unwrap_or(label).to_string();
        if let Some(i) = all.iter().position(|(d, l)| plain(l) == *name && matches!(d, Device::Gpu { safe: s, .. } if s == safe) || (name == CPU_NAME && *d == Device::Cpu)) {
            let first = all.remove(i);
            all.insert(0, first);
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gpu(index: u32, name: &str, mb: u64) -> Gpu { Gpu { index, name: name.into(), vram: mb << 20 } }
    fn devices(c: &[(Device, String)]) -> Vec<Device> { c.iter().map(|(d, _)| d.clone()).collect() }
    const G0: Device = Device::Gpu { index: 0, safe: false };
    const G1: Device = Device::Gpu { index: 1, safe: false };
    const G0S: Device = Device::Gpu { index: 0, safe: true };
    const G1S: Device = Device::Gpu { index: 1, safe: true };

    #[test]
    fn the_big_card_goes_before_the_built_in_one_and_the_processor_is_last() {
        let c = candidates(&[gpu(0, "AMD Radeon(TM) Graphics", 512), gpu(1, "AMD Radeon RX 6700 XT", 12288)], None);
        assert_eq!(devices(&c), [G1, G0, G1S, G0S, Device::Cpu]);
        assert_eq!(c[0].1, "AMD Radeon RX 6700 XT");
        assert_eq!(c[2].1, "AMD Radeon RX 6700 XT (safe mode)");
        assert_eq!(c[4].1, CPU_NAME);
    }

    #[test]
    fn no_card_means_only_the_processor() {
        assert_eq!(devices(&candidates(&[], None)), [Device::Cpu]);
        assert_eq!(devices(&candidates(&[], Some(&("Gone".into(), false)))), [Device::Cpu]);
    }

    #[test]
    fn a_device_that_worked_before_goes_first() {
        let gpus = [gpu(0, "Small", 512), gpu(1, "Big", 12288)];
        assert_eq!(candidates(&gpus, Some(&("Small".into(), false)))[0].0, G0);
        assert_eq!(candidates(&gpus, Some(&("Big".into(), true)))[0].0, G1S);
        let c = candidates(&gpus, Some(&(CPU_NAME.into(), false)));
        assert_eq!((c[0].0.clone(), c.len()), (Device::Cpu, 5));
        assert_eq!(devices(&candidates(&gpus, Some(&("Small".into(), true)))), [G0S, G1, G0, G1S, Device::Cpu]);
    }

    #[test]
    fn a_remembered_card_that_is_gone_is_ignored() {
        let gpus = [gpu(0, "Small", 512), gpu(1, "Big", 12288)];
        assert_eq!(candidates(&gpus, Some(&("Removed".into(), false))), candidates(&gpus, None));
    }

    #[test]
    fn the_command_line_word_round_trips() {
        for d in [G0, G1S, Device::Cpu] { assert_eq!(Device::parse(&d.arg()), Some(d)); }
        for bad in ["", "gpu", "gpu:", "gpu:x", "gpu:1:fast", "gpu:1:safe:x", "CPU"] { assert_eq!(Device::parse(bad), None, "{bad}"); }
    }

    #[test]
    fn this_pc_has_a_hardware_card() { // the listing itself: Windows only
        let l = list();
        println!("{l:?}");
        assert!(l.iter().all(|g| !g.name.is_empty()));
    }
}
