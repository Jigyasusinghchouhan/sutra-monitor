package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64default"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/client"
)

type checkResource struct{ c *client.Client }

func NewCheckResource() resource.Resource { return &checkResource{} }

type checkModel struct {
	ID                types.String `tfsdk:"id"`
	Type              types.String `tfsdk:"type"`
	Name              types.String `tfsdk:"name"`
	ServerID          types.String `tfsdk:"server_id"`
	Config            types.Map    `tfsdk:"config"`
	IntervalSec       types.Int64  `tfsdk:"interval_sec"`
	FailureThreshold  types.Int64  `tfsdk:"failure_threshold"`
	RecoveryThreshold types.Int64  `tfsdk:"recovery_threshold"`
	Enabled           types.Bool   `tfsdk:"enabled"`
	IsPublic          types.Bool   `tfsdk:"is_public"`
	HeartbeatToken    types.String `tfsdk:"heartbeat_token"`
}

func (r *checkResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_check"
}

func (r *checkResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "A monitoring check of any type (website, tcp, ping, snmp, ssl, dns, domain, heartbeat, systemd_service, docker_container, ...). `config` takes the type's config keys as strings; numbers and true/false are sent typed.",
		Attributes: map[string]schema.Attribute{
			"id":                 schema.StringAttribute{Computed: true, PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()}},
			"type":               schema.StringAttribute{Required: true, Description: "Check type, e.g. website, tcp, ping, snmp.", PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()}},
			"name":               schema.StringAttribute{Required: true},
			"server_id":          schema.StringAttribute{Optional: true, Description: "Required for agent-run checks; omit for monitor-run checks.", PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()}},
			"config":             schema.MapAttribute{Required: true, ElementType: types.StringType, Description: "e.g. { url = \"https://example.com\" } or { hostname = \"db\", port = \"5432\" }. Only keys you set are tracked for drift (the server adds defaults)."},
			"interval_sec":       schema.Int64Attribute{Optional: true, Computed: true, Default: int64default.StaticInt64(60)},
			"failure_threshold":  schema.Int64Attribute{Optional: true, Computed: true, Default: int64default.StaticInt64(2)},
			"recovery_threshold": schema.Int64Attribute{Optional: true, Computed: true, Default: int64default.StaticInt64(2)},
			"enabled":            schema.BoolAttribute{Optional: true, Computed: true, Default: booldefault.StaticBool(true)},
			"is_public":          schema.BoolAttribute{Optional: true, Computed: true, Default: booldefault.StaticBool(false)},
			"heartbeat_token":    schema.StringAttribute{Computed: true, Sensitive: true, Description: "Heartbeat checks only; returned once at creation.", PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()}},
		},
	}
}

func (r *checkResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

// typedValue turns "5432" into 5432 and "true" into true; anything else stays a string.
func typedValue(v string) any {
	if v == "true" || v == "false" {
		return v == "true"
	}
	if i, err := strconv.ParseInt(v, 10, 64); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(v, 64); err == nil {
		return f
	}
	return v
}

func stringify(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		if t == float64(int64(t)) {
			return strconv.FormatInt(int64(t), 10)
		}
		return strconv.FormatFloat(t, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(t)
	case nil:
		return ""
	default:
		b, _ := json.Marshal(t)
		return string(b)
	}
}

func configBody(ctx context.Context, m types.Map) (map[string]any, error) {
	in := map[string]string{}
	if d := m.ElementsAs(ctx, &in, false); d.HasError() {
		return nil, fmt.Errorf("invalid config map")
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = typedValue(v)
	}
	return out, nil
}

// refreshConfig updates only keys already tracked in state, so server-side defaults do not cause drift.
func refreshConfig(ctx context.Context, tracked types.Map, remote map[string]any) types.Map {
	cur := map[string]string{}
	_ = tracked.ElementsAs(ctx, &cur, false)
	for k, old := range cur {
		if rv, ok := remote[k]; ok {
			s := stringify(rv)
			// Keep the configured spelling when the server only normalised it (typed equal, or trailing slash).
			if stringify(typedValue(old)) != s && !strings.EqualFold(strings.TrimSuffix(old, "/"), strings.TrimSuffix(s, "/")) {
				cur[k] = s
			}
		}
	}
	m, _ := types.MapValueFrom(ctx, types.StringType, cur)
	return m
}

func (r *checkResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan checkModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	cfg, err := configBody(ctx, plan.Config)
	if err != nil {
		resp.Diagnostics.AddError("Invalid config", err.Error())
		return
	}
	body := map[string]any{
		"checkType": plan.Type.ValueString(), "name": plan.Name.ValueString(), "config": cfg,
		"intervalSec": plan.IntervalSec.ValueInt64(), "failureThreshold": plan.FailureThreshold.ValueInt64(),
		"recoveryThreshold": plan.RecoveryThreshold.ValueInt64(), "isPublic": plan.IsPublic.ValueBool(), "serverId": optStr(plan.ServerID),
	}
	chk, token, err := r.c.CreateCheck(body)
	if err != nil {
		resp.Diagnostics.AddError("Creating check failed", err.Error())
		return
	}
	if !plan.Enabled.ValueBool() {
		if err := r.c.UpdateCheck(chk.ID, map[string]any{"enabled": false}); err != nil {
			resp.Diagnostics.AddError("Disabling check failed (the check was created)", err.Error())
		}
	}
	plan.ID = types.StringValue(chk.ID)
	plan.HeartbeatToken = types.StringNull()
	if token != "" {
		plan.HeartbeatToken = types.StringValue(token)
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *checkResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var st checkModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if resp.Diagnostics.HasError() {
		return
	}
	chk, err := r.c.GetCheck(st.ID.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Reading check failed", err.Error())
		return
	}
	st.Name = types.StringValue(chk.Name)
	st.Type = types.StringValue(chk.CheckType)
	st.IntervalSec = types.Int64Value(chk.IntervalSec)
	st.FailureThreshold = types.Int64Value(chk.FailureThreshold)
	st.RecoveryThreshold = types.Int64Value(chk.RecoveryThreshold)
	st.Enabled = types.BoolValue(chk.Enabled)
	st.IsPublic = types.BoolValue(chk.IsPublic)
	st.ServerID = ptrStr(chk.ServerID)
	st.Config = refreshConfig(ctx, st.Config, chk.Config)
	resp.Diagnostics.Append(resp.State.Set(ctx, st)...)
}

func (r *checkResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, prior checkModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &prior)...)
	if resp.Diagnostics.HasError() {
		return
	}
	cfg, err := configBody(ctx, plan.Config)
	if err != nil {
		resp.Diagnostics.AddError("Invalid config", err.Error())
		return
	}
	body := map[string]any{
		"name": plan.Name.ValueString(), "config": cfg, "intervalSec": plan.IntervalSec.ValueInt64(),
		"failureThreshold": plan.FailureThreshold.ValueInt64(), "recoveryThreshold": plan.RecoveryThreshold.ValueInt64(),
		"enabled": plan.Enabled.ValueBool(), "isPublic": plan.IsPublic.ValueBool(),
	}
	if err := r.c.UpdateCheck(prior.ID.ValueString(), body); err != nil {
		resp.Diagnostics.AddError("Updating check failed", err.Error())
		return
	}
	plan.ID, plan.HeartbeatToken = prior.ID, prior.HeartbeatToken
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *checkResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var st checkModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if err := r.c.DeleteCheck(st.ID.ValueString()); err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Deleting check failed", err.Error())
	}
}

func (r *checkResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
