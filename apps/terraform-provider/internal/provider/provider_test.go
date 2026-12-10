package provider

import (
	"context"
	"testing"

	"github.com/hashicorp/terraform-plugin-framework/types"
)

func TestTypedValue(t *testing.T) {
	if typedValue("5432") != int64(5432) || typedValue("true") != true || typedValue("https://x") != "https://x" || typedValue("1.5") != 1.5 {
		t.Fatal("typedValue")
	}
}

func TestRefreshConfigKeepsOnlyTrackedKeys(t *testing.T) {
	ctx := context.Background()
	tracked, _ := types.MapValueFrom(ctx, types.StringType, map[string]string{"hostname": "db", "port": "5432", "url": "https://x.example"})
	got := refreshConfig(ctx, tracked, map[string]any{"hostname": "db", "port": float64(5432), "timeoutMs": float64(10000), "url": "https://x.example/"})
	m := map[string]string{}
	got.ElementsAs(ctx, &m, false)
	if len(m) != 3 || m["port"] != "5432" || m["url"] != "https://x.example" {
		t.Fatalf("%v", m)
	}
	got = refreshConfig(ctx, tracked, map[string]any{"port": float64(6432)})
	got.ElementsAs(ctx, &m, false)
	if m["port"] != "6432" {
		t.Fatalf("drift not detected: %v", m)
	}
}

func TestResolveRequiresURLAndToken(t *testing.T) {
	t.Setenv("SUTRA_URL", "")
	t.Setenv("SUTRA_TOKEN", "")
	_, _, d := resolve(providerModel{URL: types.StringNull(), Token: types.StringNull()})
	if len(d.Errors()) != 2 {
		t.Fatalf("want 2 errors, got %d", len(d.Errors()))
	}
	t.Setenv("SUTRA_URL", "http://x")
	u, tok, d := resolve(providerModel{URL: types.StringNull(), Token: types.StringValue("sutra_pat_a")})
	if d.HasError() || u != "http://x" || tok != "sutra_pat_a" {
		t.Fatal("resolve")
	}
}
