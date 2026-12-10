package provider

import (
	"context"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"
	"github.com/sutra-monitor/terraform-provider-sutra/internal/client"
)

type serverResource struct{ c *client.Client }

func NewServerResource() resource.Resource { return &serverResource{} }

type serverModel struct {
	ID            types.String `tfsdk:"id"`
	DisplayName   types.String `tfsdk:"display_name"`
	Hostname      types.String `tfsdk:"hostname"`
	Hosting       types.String `tfsdk:"hosting"`
	Stage         types.String `tfsdk:"stage"`
	OSFamily      types.String `tfsdk:"os_family"`
	AWSInstanceID types.String `tfsdk:"aws_instance_id"`
	AWSRegion     types.String `tfsdk:"aws_region"`
	Tags          types.List   `tfsdk:"tags"`
	AgentStatus   types.String `tfsdk:"agent_status"`
}

func (r *serverResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_server"
}

func (r *serverResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	useState := stringplanmodifier.UseStateForUnknown()
	resp.Schema = schema.Schema{
		Description: "A monitored server. Enrol its agent separately (`sutra enroll-token <id>`).",
		Attributes: map[string]schema.Attribute{
			"id":              schema.StringAttribute{Computed: true, PlanModifiers: []planmodifier.String{useState}},
			"display_name":    schema.StringAttribute{Required: true},
			"hostname":        schema.StringAttribute{Required: true, Description: "Host label / hostname."},
			"hosting":         schema.StringAttribute{Optional: true, Computed: true, Description: "aws or on_prem (default on_prem).", PlanModifiers: []planmodifier.String{useState}},
			"stage":           schema.StringAttribute{Optional: true, Computed: true, Description: "production, staging or development (create-only; default production).", PlanModifiers: []planmodifier.String{useState, stringplanmodifier.RequiresReplace()}},
			"os_family":       schema.StringAttribute{Optional: true, Description: "linux, windows, macos or docker."},
			"aws_instance_id": schema.StringAttribute{Optional: true},
			"aws_region":      schema.StringAttribute{Optional: true},
			"tags":            schema.ListAttribute{Optional: true, ElementType: types.StringType, Description: "Extra tags (create-only; the API cannot edit them)."},
			"agent_status":    schema.StringAttribute{Computed: true},
		},
	}
}

func (r *serverResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func optStr(s types.String) any {
	if s.IsNull() || s.IsUnknown() {
		return nil
	}
	return s.ValueString()
}

func ptrStr(p *string) types.String {
	if p == nil || *p == "" {
		return types.StringNull()
	}
	return types.StringValue(*p)
}

func (r *serverResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan serverModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"displayName": plan.DisplayName.ValueString(), "hostname": plan.Hostname.ValueString()}
	for k, v := range map[string]types.String{"hosting": plan.Hosting, "environment": plan.Stage, "osFamily": plan.OSFamily, "awsInstanceId": plan.AWSInstanceID, "awsRegion": plan.AWSRegion} {
		if x := optStr(v); x != nil {
			body[k] = x
		}
	}
	if !plan.Tags.IsNull() && !plan.Tags.IsUnknown() {
		var tags []string
		resp.Diagnostics.Append(plan.Tags.ElementsAs(ctx, &tags, false)...)
		body["tags"] = tags
	}
	s, err := r.c.CreateServer(body)
	if err != nil {
		resp.Diagnostics.AddError("Creating server failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, merge(plan, s, true))...)
}

// merge copies server-owned values onto the model. Optional-only attributes keep the configured value on create.
func merge(m serverModel, s *client.Server, keepConfigured bool) serverModel {
	m.ID = types.StringValue(s.ID)
	m.DisplayName = types.StringValue(s.Name)
	if s.HostLabel != "" {
		m.Hostname = types.StringValue(s.HostLabel)
	}
	m.Hosting = types.StringValue(s.Hosting)
	m.AgentStatus = types.StringValue(s.AgentStatus)
	if m.Stage.IsNull() || m.Stage.IsUnknown() {
		stage := "production"
		for _, t := range s.Tags {
			if t == "production" || t == "staging" || t == "development" {
				stage = t
				break
			}
		}
		m.Stage = types.StringValue(stage)
	}
	if !keepConfigured {
		m.OSFamily = ptrStr(s.OSFamily)
		m.AWSInstanceID = ptrStr(s.AWSInstanceID)
		m.AWSRegion = ptrStr(s.AWSRegion)
	}
	return m
}

func (r *serverResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var st serverModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if resp.Diagnostics.HasError() {
		return
	}
	s, err := r.c.GetServer(st.ID.ValueString())
	if client.IsNotFound(err) {
		resp.State.RemoveResource(ctx)
		return
	}
	if err != nil {
		resp.Diagnostics.AddError("Reading server failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, merge(st, s, false))...)
}

func (r *serverResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan serverModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	body := map[string]any{"displayName": plan.DisplayName.ValueString(), "hostname": plan.Hostname.ValueString()}
	if x := optStr(plan.Hosting); x != nil {
		body["environment"] = x // PATCH calls hosting "environment"
	}
	// null clears the field server-side
	body["osFamily"], body["awsInstanceId"], body["awsRegion"] = optStr(plan.OSFamily), optStr(plan.AWSInstanceID), optStr(plan.AWSRegion)
	if err := r.c.UpdateServer(plan.ID.ValueString(), body); err != nil {
		resp.Diagnostics.AddError("Updating server failed", err.Error())
		return
	}
	s, err := r.c.GetServer(plan.ID.ValueString())
	if err != nil {
		resp.Diagnostics.AddError("Reading server failed", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, merge(plan, s, true))...)
}

func (r *serverResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var st serverModel
	resp.Diagnostics.Append(req.State.Get(ctx, &st)...)
	if err := r.c.DeleteServer(st.ID.ValueString()); err != nil && !client.IsNotFound(err) {
		resp.Diagnostics.AddError("Deleting server failed", err.Error())
	}
}

func (r *serverResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}
