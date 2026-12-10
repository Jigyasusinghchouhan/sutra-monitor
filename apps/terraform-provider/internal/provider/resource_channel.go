package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/client"
)

type channelResource struct{ c *client.Client }

func NewChannelResource() resource.Resource { return &channelResource{} }

type channelModel struct {
	ID            types.String `tfsdk:"id"`
	Kind          types.String `tfsdk:"kind"`
	Name          types.String `tfsdk:"name"`
	Target        types.String `tfsdk:"target"`
	SigningSecret types.String `tfsdk:"signing_secret"`
	Enabled       types.Bool   `tfsdk:"enabled"`
	PolicyOnly    types.Bool   `tfsdk:"policy_only"`
}

func (r *channelResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_notification_channel"
}

func (r *channelResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	resp.Schema = schema.Schema{
		Description: "A notification channel. `target` and `signing_secret` are write-only on the API side (never read back), so out-of-band changes to them are not detected.",
		Attributes: map[string]schema.Attribute{
			"id":             schema.StringAttribute{Computed: true, PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()}},
			"kind":           schema.StringAttribute{Required: true, Description: "slack, teams_webhook, pagerduty, webhook, google_chat or email.", PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace()}},
			"name":           schema.StringAttribute{Required: true},
			"target":         schema.StringAttribute{Required: true, Sensitive: true, Description: "Webhook URL, routing key or comma separated recipients."},
			"signing_secret": schema.StringAttribute{Optional: true, Sensitive: true, Description: "Signed webhook secret (kind = webhook)."},
			"enabled":        schema.BoolAttribute{Optional: true, Computed: true, Default: booldefault.StaticBool(true)},
			"policy_only":    schema.BoolAttribute{Optional: true, Computed: true, Default: booldefault.StaticBool(false), Description: "Only notify through escalation policies."},
		},
	}
}

func (r *channelResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *channelResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan channelModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"kind": plan.Kind.ValueString(), "name": plan.Name.ValueString(), "target": plan.Target.ValueString(),
		"enabled": plan.Enabled.ValueBool(), "policyOnly": plan.PolicyOnly.ValueBool()}
	if x := optStr(plan.SigningSecret); x != nil {
		body["signingSecret"] = x
	}
	id, err := r.c.CreateChannel(body)
	if err != nil {
		resp.Diagnostics.AddError("Creating notification channel failed", err.Error())
		return
	}
	plan.ID = types.StringValue(id)
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *channelResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var st channelModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if resp.Diagnostics.HasError() {
		return
	}
	ch, err := r.c.GetChannel(st.ID.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Reading notification channel failed", err.Error())
		return
	}
	st.Kind, st.Name = types.StringValue(ch.Kind), types.StringValue(ch.Name)
	st.Enabled, st.PolicyOnly = types.BoolValue(ch.Enabled), types.BoolValue(ch.PolicyOnly)
	resp.Diagnostics.Append(resp.State.Set(ctx, st)...)
}

func (r *channelResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, prior channelModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &prior)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"name": plan.Name.ValueString(), "enabled": plan.Enabled.ValueBool(), "policyOnly": plan.PolicyOnly.ValueBool()}
	if plan.Target.ValueString() != prior.Target.ValueString() {
		body["target"] = plan.Target.ValueString()
	}
	if x := optStr(plan.SigningSecret); x != nil && plan.SigningSecret.ValueString() != prior.SigningSecret.ValueString() {
		body["signingSecret"] = x
	}
	if err := r.c.UpdateChannel(prior.ID.ValueString(), body); err != nil {
		resp.Diagnostics.AddError("Updating notification channel failed", err.Error())
		return
	}
	plan.ID = prior.ID
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *channelResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var st channelModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if err := r.c.DeleteChannel(st.ID.ValueString()); err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Deleting notification channel failed", err.Error())
	}
}

func (r *channelResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
