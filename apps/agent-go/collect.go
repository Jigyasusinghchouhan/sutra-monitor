package main

import (
	"math"
	"os"
	"runtime"
	"sort"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/process"
)

func defaultDisk() string {
	if runtime.GOOS == "windows" {
		if d := os.Getenv("SystemDrive"); d != "" {
			return d + "\\"
		}
		return "C:\\"
	}
	return "/"
}

func round1(f float64) float64 { return math.Round(f*10) / 10 }

func osName() string {
	if info, err := host.Info(); err == nil {
		name := info.Platform
		if name == "" {
			name = runtime.GOOS
		}
		if info.PlatformVersion != "" {
			name += " " + info.PlatformVersion
		}
		if info.KernelVersion != "" && runtime.GOOS != "windows" {
			name += " (" + info.OS + " " + info.KernelVersion + ")"
		}
		return name + " [" + runtime.GOARCH + "]"
	}
	return runtime.GOOS + " [" + runtime.GOARCH + "]"
}

// collect gathers what the platform supports; any value gopsutil cannot read on this OS is reported as null.
func collect(diskPath string) (map[string]any, map[string]any) {
	res := map[string]any{"cpuPercent": nil, "memPercent": nil, "memUsedMb": nil, "memTotalMb": nil, "diskPercent": nil, "diskUsedGb": nil, "diskTotalGb": nil}
	if p, err := cpu.Percent(time.Second, false); err == nil && len(p) == 1 {
		res["cpuPercent"] = round1(p[0])
	}
	if m, err := mem.VirtualMemory(); err == nil && m.Total > 0 {
		res["memPercent"] = round1(m.UsedPercent)
		res["memUsedMb"] = math.Round(float64(m.Total-m.Available) / 1048576)
		res["memTotalMb"] = math.Round(float64(m.Total) / 1048576)
	}
	if d, err := disk.Usage(diskPath); err == nil && d.Total > 0 {
		res["diskPercent"] = round1(d.UsedPercent)
		res["diskUsedGb"] = round1(float64(d.Used) / 1e9)
		res["diskTotalGb"] = round1(float64(d.Total) / 1e9)
	}
	inv := map[string]any{}
	if info, err := host.Info(); err == nil && info.BootTime > 0 {
		inv["system"] = map[string]any{"bootTime": time.Unix(int64(info.BootTime), 0).UTC().Format(time.RFC3339), "uptimeSec": info.Uptime}
	}
	if parts, err := disk.Partitions(false); err == nil {
		vols := []map[string]any{}
		for _, p := range parts {
			u, err := disk.Usage(p.Mountpoint)
			if err != nil || u.Total == 0 {
				continue
			}
			vols = append(vols, map[string]any{"mount": p.Mountpoint, "label": nil, "fsType": p.Fstype, "totalGb": round1(float64(u.Total) / 1e9), "usedGb": round1(float64(u.Used) / 1e9), "percent": round1(u.UsedPercent)})
			if len(vols) >= 64 {
				break
			}
		}
		inv["volumes"] = map[string]any{"ok": true, "items": vols}
	}
	if procs, err := process.Processes(); err == nil {
		type row struct {
			pid  int32
			name string
			mem  float64
			cpu  float64
		}
		rows := []row{}
		for _, p := range procs {
			n, err := p.Name()
			if err != nil || n == "" {
				continue
			}
			var mb float64
			if mi, err := p.MemoryInfo(); err == nil && mi != nil {
				mb = float64(mi.RSS) / 1048576
			}
			c, _ := p.CPUPercent()
			rows = append(rows, row{p.Pid, n, mb, c})
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].mem > rows[j].mem })
		top := []map[string]any{}
		for i, r := range rows {
			if i >= 25 {
				break
			}
			top = append(top, map[string]any{"pid": r.pid, "name": r.name, "cpuPercent": round1(r.cpu), "memMb": round1(r.mem)})
		}
		inv["topProcesses"] = map[string]any{"ok": true, "items": top}
	}
	return res, inv
}
